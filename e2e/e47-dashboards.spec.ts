import path from "node:path";

import { test, type Locator, type Page } from "@playwright/test";

import type { Chart, QueryResult } from "../dto/visualisation/dashboard";
import arVisualisation from "../messages/ar/visualisation.json";
import enOrganisation from "../messages/en/organisation.json";
import enVisualisation from "../messages/en/visualisation.json";
import { formulaText, parseFormula } from "../utils/visualisation/formula";
import { npsOf, plotOf, spotsOf, stepsOf } from "../utils/visualisation/plot";
import { expectNoSidewaysScroll, ok, type MadeForm } from "./forms-e29";
import { PASSWORD } from "./users";
import { approvalDocument, expect, filled, signIn, TEXT, widget, World, type Person } from "./workflows-e37";

// E4.7 in the browser: the new kinds of charts, a calculated measure made in the
// editor, what is behind a chart, sharing, a workflow's ready-made dashboard and
// what a screen reader is given, in English and Arabic. What the API refuses is
// in e2e/dashboards-e47-curl.sh. In throwaway organisations (tag e47).
// With E47_SHOTS=<folder> it keeps pictures of every chart.

/* eslint-disable @typescript-eslint/no-explicit-any */
test.describe.configure({ mode: "default" });
test.setTimeout(2 * 60_000);

const V = enVisualisation;
const AR = arVisualisation;
const COMMON = TEXT.en.common;

// ── no browser needed ───────────────────────────────────────────────────────

const answer = (columns: [string, "dimension" | "measure"][], rows: object[], more: object = {}): QueryResult =>
  ({ columns: columns.map(([key, kind]) => ({ key, kind, type: kind === "measure" ? "number" : "text", label: key })), rows, labels: {}, truncated: false, ...more }) as unknown as QueryResult;
const chartOf = (type: string, dimensions: string[], measures: string[] = ["n"]): Chart => ({
  schema: "chart/1.0", type, title: "", query: {
    schema: "query/1.0", source: { type: "form", form_id: 1 }, dimensions: dimensions.map((field) => ({ field })),
    measures: measures.map((name) => ({ name, agg: "count" })), sort: [], limit: 1000,
  },
}) as unknown as Chart;

test.describe("formulas", () => {
  const rule = (text: string) => parseFormula(text, ["A", "B", "C"]);
  test("are read in the order of arithmetic and written back the same", () => {
    for (const text of ["A + B * C", "(A + B) * C", "A - (B - C)", "A / B * 100", "round((A - B) / C * 100, 1)", "min(A, B)", "if(A > B, A, B)", "A * 1e-7", "A / 1e+24"]) {
      const read = rule(text);
      expect(read, text).toHaveProperty("rule");
      const written = formulaText((read as any).rule);
      expect(written, text).not.toBeNull();
      expect(rule(written!), text).toEqual(read);
    }
    expect(rule("A + B * C")).toEqual({ rule: { "+": [{ var: "A" }, { "*": [{ var: "B" }, { var: "C" }] }] } });
  });
  test("take Arabic digits and signs", () => expect(rule("A ÷ B × ١٠٠")).toEqual(rule("A / B * 100")));
  test("say what is wrong", () => {
    for (const text of ["", "A +", "(A", "A B", "A ** B", "round()", "A; B"]) expect(rule(text), text).toEqual({ problem: "syntax" });
    for (const text of ["A > B", "not(A)", "(A > B) * 2", "if(A > B, A > C, B)"]) expect(rule(text), text).toEqual({ problem: "noNumber" });
    expect(rule("A + D")).toEqual({ problem: "unknown", name: "D" });
  });
});

test.describe("what is drawn", () => {
  test("an NPS: promoters less detractors, unanswered left out", () => {
    const rows = [[10, 3], [9, 1], [8, 2], [6, 1], [0, 1], [null, 9]].map(([v, n]) => ({ q: v, n }));
    expect(npsOf(chartOf("nps", ["q"]), answer([["q", "dimension"], ["n", "measure"]], rows)))
      .toMatchObject({ score: 25, promoters: 4, passives: 2, detractors: 2, answers: 8 });
    expect(npsOf(chartOf("nps", ["q"]), answer([["q", "dimension"], ["n", "measure"]], []))).toBeNull();
  });
  test("a funnel of numbers keeps their order", () => {
    const chart = chartOf("funnel", [], ["a", "b"]);
    const result = answer([["a", "measure"], ["b", "measure"]], [{ a: 10, b: 4 }]);
    expect(stepsOf(result, plotOf(chart, result)!).steps.map((s) => s.amount)).toEqual([10, 4]);
  });
  test("a map says how many units have no place", () => {
    const result = answer([["unit", "dimension"], ["n", "measure"]], [{ unit: 1, n: 3 }, { unit: 2, n: 1 }], {
      places: { "1": { latitude: 30, longitude: 31 } },
    });
    const { spots, notes } = spotsOf(chartOf("map", ["unit"]), result);
    expect(spots.map((s) => [s.value, s.latitude, s.longitude])).toEqual([[1, 30, 31]]);
    expect(notes).toEqual([{ kind: "noPlace", count: 1 }]);
  });
});

// ── on real data ────────────────────────────────────────────────────────────

test.describe("in the browser", () => {
  let world: World;
  let form: MadeForm;
  let admin: Person; // signed in once the units exist
  let viewer: Person; // in Cairo: submissions and dashboards
  let outsider: Person; // dashboards only
  const people: Person[] = [];
  let board: any;
  let workflowId = 0;
  const units: Record<string, number> = {};
  const TITLES = { stacked_bar: "Stacked", nps: "Recommend", heatmap: "Heat", funnel: "Steps", scatter: "Points", map: "Branches" } as const;
  const shot = async (page: Page, name: string) => {
    if (process.env.E47_SHOTS) await page.screenshot({ path: path.join(process.env.E47_SHOTS, `${name}.png`), fullPage: true });
  };
  const hire = async (key: string, unit: number, role: number) => {
    const username = `e47_${key}_${world.run}`.toLowerCase();
    await ok(await admin.api.post("/employees", {
      data: { first_name: key, last_name: "Share", username, email: `${username}@example.com`, password: PASSWORD, unit_id: unit, role_id: role },
    }), 201);
    const person = await signIn(`${username}@example.com`);
    people.push(person);
    return person;
  };

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    world = await World.open(browser, "e47");
    const places: [string, number | null, number | null][] = [["Cairo", 30.04, 31.24], ["Riyadh", 24.71, 46.68], ["Dubai", 25.2, 55.27], ["Nowhere", null, null]];
    for (const [name, latitude, longitude] of places) {
      units[name] = (await ok(await world.admin.api.post("/units", {
        data: { name, organisation_id: world.fx.A.org_id, type: "branch", parent_unit_id: world.fx.A.unit_id, latitude, longitude },
      }), 201)).id;
    }
    admin = await signIn(world.fx.A.email);
    people.push(admin);
    const reader = await world.role(`Reader ${world.run}`, ["submissions:read", "dashboards:read"]);
    const plain = await world.role(`Plain ${world.run}`, ["dashboards:read"]);
    viewer = await hire("Vera", units.Cairo, reader);
    outsider = await hire("Omar", units.Riyadh, plain);
    const senders = [viewer, outsider, await hire("Dana", units.Dubai, plain), await hire("Noor", units.Nowhere, plain)];
    form = await world.form({
      name: `Visits ${world.run}`,
      fields: [
        { key: "rec", question: "Would you recommend us?", type: "nps", order: 0 },
        { key: "colour", question: "Colour", type: "single_choice", options: ["Red", "Blue", "Green"], order: 1 },
      ],
    });
    const given: [number, number, string][] = [
      [0, 10, "Red"], [0, 9, "Blue"], [0, 3, "Red"], [0, 8, "Green"], [1, 10, "Blue"], [1, 2, "Blue"], [2, 9, "Green"], [2, 10, "Red"], [3, 7, "Red"],
    ];
    for (const [who, points, colour] of given) {
      await world.respond(senders[who], form, { [form.f("Would you recommend us?")]: points, [form.f("Colour")]: colour });
    }
    const days = await world.form({ name: `Leave ${world.run}`, fields: [{ key: "days", question: "Days", type: "number", order: 0 }] });
    workflowId = (await world.workflow(`Leave flow ${world.run}`, approvalDocument(days, { approvers: [{ kind: "employee", employee_id: world.admin.id }] }), true)).id;
    await world.respond(viewer, days, { [days.f("Days")]: 5 });
    await world.runEngine();

    const count = [{ name: "n", agg: "count" }];
    const query = (dimensions: string[], measures: object[] = count) => ({
      schema: "query/1.0", source: { type: "form", form_id: form.id }, measures, dimensions: dimensions.map((field) => ({ field })), sort: [], limit: 1000,
    });
    const rec = `answers.${form.key("Would you recommend us?")}`;
    const colour = `answers.${form.key("Colour")}`;
    const queries: Record<keyof typeof TITLES, object> = {
      stacked_bar: query(["unit", colour]), nps: query([rec]), heatmap: query(["unit", colour]), funnel: query([colour]),
      scatter: query(["unit"], [...count, { name: "a", agg: "avg", field: rec }]), map: query(["unit"]),
    };
    board = await ok(await admin.api.post("/dashboards", {
      data: {
        name: `Board ${world.run}`,
        definition: {
          schema: "dashboard/1.0", filters: [],
          widgets: Object.entries(TITLES).map(([type, title], i) => ({
            id: `w${i}`, x: (i % 3) * 4, y: Math.floor(i / 3) * 5, w: 4, h: 5,
            chart: { schema: "chart/1.0", type, title, query: queries[type as keyof typeof TITLES] },
          })),
        },
      },
    }), 201);
  });
  test.afterEach(() => world?.closePages());
  test.afterAll(async () => {
    test.setTimeout(3 * 60_000);
    for (const person of people) await person.api.dispose();
    if (world) await world.remove();
  });

  const rowsOf = (table: Locator) =>
    table.getByRole("row").evaluateAll((rows) => rows.slice(1).map((r) => Array.from(r.querySelectorAll("th,td")).map((c) => (c.textContent ?? "").trim()).filter(Boolean)));

  async function drawnIn(page: Page, texts: typeof V) {
    for (const [type, title] of Object.entries(TITLES)) {
      const card = widget(page, title);
      if (type === "funnel") await expect(card.getByRole("list", { name: title, exact: true }).getByRole("listitem")).toHaveCount(3);
      else if (type === "nps") await expect(card.getByRole("img")).toHaveAttribute("aria-label", new RegExp(`^${title}: `));
      else {
        const name = (texts.chart.types as Record<string, string>)[type];
        await expect(card.getByRole("img", { name: new RegExp(`^${name}: ${title}`) }).locator("svg")).toBeVisible();
      }
    }
  }

  for (const [lang, texts] of [["en", V], ["ar", AR as unknown as typeof V]] as const) {
    test(`every new chart is drawn, and its numbers can be read without seeing it (${lang})`, async () => {
      const errors: string[] = [];
      const page = await world.page(admin, `/visualisation/${board.id}`, { lang }, (p) => void p.on("pageerror", (e) => errors.push(e.message)));
      await drawnIn(page, texts);
      // promoters 5 of 9, detractors 2
      await expect(widget(page, TITLES.nps).getByRole("img").locator("text")).toHaveText(/33/);
      const heard = widget(page, TITLES.map).getByRole("table", { name: filled(texts.chart.values, { name: TITLES.map }) });
      expect((await rowsOf(heard)).sort()).toEqual([["Cairo", "4"], ["Dubai", "2"], ["Nowhere", "1"], ["Riyadh", "2"]]);
      await expect(heard.getByRole("rowheader", { name: "Cairo", exact: true })).toHaveCount(1);
      // the unit without a place is said, not dropped
      await expect(widget(page, TITLES.map).getByText(lang === "en" ? /^1 unit has no place/ : /^وحدة واحدة بلا موقع/)).toBeVisible();
      await expectNoSidewaysScroll(page, `the dashboard in ${lang}`);
      await shot(page, `board-${lang}`);
      expect(errors).toEqual([]);
    });
  }

  test("in the dark and on a phone", async () => {
    const dark = await world.page(admin, `/visualisation/${board.id}`, { dark: true });
    await drawnIn(dark, V);
    await shot(dark, "board-dark");
    const phone = await world.page(admin, `/visualisation/${board.id}`, { size: "phone" });
    await drawnIn(phone, V);
    await expectNoSidewaysScroll(phone, "the dashboard on a phone");
    await shot(phone, "board-phone");
  });

  test("a chart opens the responses behind it, and one mark only its own", async () => {
    const page = await world.page(admin, `/visualisation/${board.id}`);
    await page.getByRole("button", { name: filled(V.widget.records, { name: TITLES.map }), exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("listitem")).toHaveCount(9);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    // by keyboard, on a step of the funnel
    await widget(page, TITLES.funnel).getByRole("button", { name: /Blue/ }).press("Enter");
    await expect(dialog.getByRole("listitem")).toHaveCount(3);
    await shot(page, "records");
    await page.keyboard.press("Escape");
    // by the mouse, on the map
    await widget(page, TITLES.map).getByRole("img").getByText("Riyadh").click({ force: true });
    await expect(dialog.getByRole("listitem")).toHaveCount(2);
    await dialog.getByRole("link").first().click();
    await page.waitForURL(/\/submissions\/\d+/);
  });

  test("a calculated measure is made in the editor, drawn, and deleted", async () => {
    const page = await world.page(admin, `/visualisation/${board.id}`);
    await page.getByRole("button", { name: COMMON.edit, exact: true }).click();
    await page.getByRole("button", { name: filled(V.widget.edit, { name: TITLES.stacked_bar }), exact: true }).click();
    const editor = page.getByRole("dialog", { name: V.editor.titleEdit });
    await editor.getByText(V.calculated.title, { exact: true }).click();
    await editor.getByRole("button", { name: V.calculated.new, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: V.calculated.new });
    await dialog.getByLabel(V.calculated.name, { exact: true }).fill("Double");
    const formula = dialog.getByRole("textbox", { name: V.calculated.formula });
    await formula.fill("A + Z");
    await expect(dialog.getByText(filled(V.calculated.unknown, { name: "Z" }))).toBeVisible();
    await formula.fill("A + B");
    await shot(page, "measure");
    await dialog.getByRole("button", { name: COMMON.save, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(editor.getByText("Double", { exact: true }).first()).toBeVisible();
    // a number shows it
    await editor.getByRole("button", { name: V.chart.types.kpi, exact: true }).click();
    await editor.getByLabel(V.editor.aggregate, { exact: true }).selectOption("calculated");
    await expect(editor.getByRole("region", { name: V.editor.preview }).locator("p.text-3xl")).toHaveText("18");
    await shot(page, "editor");
    // another formula: the preview and, once it is applied, the chart on the page follow, and the chart's name too
    const change = async (text: string, name: string, from: string) => {
      await editor.getByRole("button", { name: filled(V.calculated.edit, { name: from }), exact: true }).click();
      const again = page.getByRole("dialog", { name: V.calculated.titleEdit });
      await again.getByLabel(V.calculated.name, { exact: true }).fill(name);
      await again.getByRole("textbox", { name: V.calculated.formula }).fill(text);
      await again.getByRole("button", { name: COMMON.save, exact: true }).click();
      await expect(again).toHaveCount(0);
    };
    await change("A + B + 1", "Double", "Double");
    await expect(editor.getByRole("region", { name: V.editor.preview }).locator("p.text-3xl")).toHaveText("19");
    await editor.getByRole("button", { name: V.editor.apply, exact: true }).click();
    await expect(widget(page, TITLES.stacked_bar).locator("p.text-3xl")).toHaveText("19");
    // closed without applying: the measure changed all the same
    await page.getByRole("button", { name: filled(V.widget.edit, { name: TITLES.stacked_bar }), exact: true }).click();
    await editor.getByText(V.calculated.title, { exact: true }).click();
    await change("A", "Single", "Double");
    await editor.getByRole("button", { name: COMMON.close, exact: true }).click();
    await expect(widget(page, TITLES.stacked_bar).locator("p.text-3xl")).toHaveText("9");
    await expect(widget(page, TITLES.stacked_bar).getByText("Single", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: filled(V.widget.edit, { name: TITLES.stacked_bar }), exact: true }).click();
    await editor.getByText(V.calculated.title, { exact: true }).click();
    page.on("dialog", (d) => void d.accept());
    await editor.getByRole("button", { name: filled(V.calculated.delete, { name: "Single" }), exact: true }).click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog", { name: V.calculated.deleteTitle })).getByRole("button", { name: COMMON.delete, exact: true }).click();
    await expect(page.getByText(V.calculated.deleted)).toBeVisible();
    await expect(editor.getByText(V.editor.problems.calculatedGone)).toBeVisible();
  });

  test("a dashboard is private until it is shared, and then shows no more than each may see", async () => {
    const before = await world.page(viewer, `/visualisation/${board.id}`);
    await expect(before.getByText(V.dashboard.notFoundTitle)).toBeVisible();

    const page = await world.page(admin, `/visualisation/${board.id}`);
    await page.getByRole("button", { name: V.dashboard.share, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: V.sharing.title });
    await expect(dialog.getByText(V.sharing.nobody)).toBeVisible();
    await dialog.getByLabel(V.sharing.addKind, { exact: true }).selectOption("role");
    await dialog.getByLabel(V.sharing.addRole, { exact: true }).selectOption({ label: `Reader ${world.run}` });
    await dialog.getByLabel(V.sharing.addKind, { exact: true }).selectOption("unit");
    await dialog.getByLabel(V.sharing.addUnit, { exact: true }).selectOption({ label: "Riyadh" });
    await expect(dialog.getByRole("listitem")).toHaveCount(2);
    await shot(page, "sharing");
    await dialog.getByRole("button", { name: COMMON.save, exact: true }).click();
    await expect(page.getByText(V.sharing.saved)).toBeVisible();

    const hers = await world.page(viewer, "/visualisation");
    await expect(hers.getByText(V.list.shared)).toBeVisible();
    await hers.getByText(`Board ${world.run}`).first().click();
    // her own unit's four, not the nine
    const heard = widget(hers, TITLES.map).getByRole("table");
    await expect(heard).toHaveCount(1);
    expect(await rowsOf(heard)).toEqual([["Cairo", "4"]]);
    await expect(hers.getByRole("button", { name: V.dashboard.share, exact: true })).toHaveCount(0);

    const his = await world.page(outsider, `/visualisation/${board.id}`);
    await expect(his.getByText(V.widget.lockedBody)).toHaveCount(6);
    for (const title of Object.values(TITLES)) await expect(his.getByText(title, { exact: true })).toHaveCount(0);
  });

  test("a workflow has a ready-made dashboard", async () => {
    const page = await world.page(admin, "/visualisation");
    await page.getByRole("button", { name: V.list.readyMade, exact: true }).click();
    await page.getByRole("dialog").getByRole("link", { name: `Leave flow ${world.run}`, exact: true }).click();
    await page.waitForURL(new RegExp(`/visualisation/workflow/${workflowId}$`));
    await expect(page.getByText(V.readyMade.workflowSubtitle)).toBeVisible();
    await expect(page.locator("p.text-3xl").first()).toBeVisible();
    await expect(page.getByText(COMMON.loading)).toHaveCount(0);
    await shot(page, "workflow");
    await expect(page.getByText(V.widget.failed)).toHaveCount(0);
  });

  test("a unit's place is set on the organisation page's form", async () => {
    const page = await world.page(admin, "/organisation");
    await page.getByRole("button", { name: /manage units/i }).first().click();
    const row = page.getByText("Nowhere", { exact: true }).locator("..");
    await row.hover();
    await row.getByRole("button", { name: COMMON.edit, exact: true }).click();
    await expect(page.getByText(enOrganisation.fields.placeHint)).toBeVisible();
    await page.locator('input[type=number][max="90"]').fill("15.5");
    await page.locator('input[type=number][max="180"]').fill("32.5");
    await shot(page, "unit");
    const saved = page.waitForResponse((r) => r.url().includes(`/units/${units.Nowhere}`) && r.request().method() === "PATCH");
    await page.getByRole("button", { name: COMMON.save, exact: true }).last().click();
    expect(await (await saved).json()).toMatchObject({ latitude: 15.5, longitude: 32.5 });
  });
});
