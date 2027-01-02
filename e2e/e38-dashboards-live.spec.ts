import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { test, type Locator, type Page } from "@playwright/test";

import enNavigation from "../messages/en/navigation.json";
import arVisualisation from "../messages/ar/visualisation.json";
import enVisualisation from "../messages/en/visualisation.json";
import { expectNoSidewaysScroll, made, ok, type MadeForm } from "./forms-e29";
import { answersTo, expect, filled, kpi, signIn, TEXT, widget, World, type Person } from "./workflows-e37";
import { PASSWORD } from "./users";

// E3.8 in the browser: the dashboards, on real data. What the API does with a
// query, a filter or a saved dashboard is in e2e/dashboards-curl.sh; the grid,
// the filters in the address and echarts' options are in e38-dashboards.spec.ts.
// This spec is what a person does: builds a dashboard from a form with a live
// preview, saves it, filters it, moves its charts with the buttons, opens the
// ready-made one, and what the manager, the creator of a form and a person
// with no permission get to see.
//
// All in throwaway organisations (the isolation fixture, tag e38live). Needs
// the 5c6d7e8f9a0b migration. What it makes in them goes with them; the three
// dashboard tables are emptied by SQL first, in case the removal doesn't.

/* eslint-disable @typescript-eslint/no-explicit-any */

// one worker, but each test stands alone: a failure doesn't skip the others
test.describe.configure({ mode: "default" });
test.setTimeout(2 * 60_000);

const V = enVisualisation;
const AR = arVisualisation;
const COMMON = TEXT.en.common;

// ── python, for what the API has no endpoint for ────────────────────────────

const API_DIR = path.resolve(__dirname, "../../cx-api");
const PYTHON = process.env.E2E_API_PYTHON
  ?? path.join(API_DIR, process.platform === "win32" ? "venv/Scripts/python.exe" : "venv/bin/python");

async function python(code: string, ...args: (string | number)[]): Promise<void> {
  await promisify(execFile)(PYTHON, ["-c", code, ...args.map(String)], {
    cwd: API_DIR, encoding: "utf8", timeout: 180_000, env: { ...process.env, PYTHONUTF8: "1" },
  });
}

// Nothing in the API sets when a response was given: "id=2026-03-10T10:00:00Z"
const BACKDATE = `
import sys
from datetime import datetime
from sqlalchemy import text
from db import system_session
with system_session() as db:
    for pair in sys.argv[1:]:
        submission, when = pair.split("=")
        moment = datetime.fromisoformat(when.replace("Z", "+00:00"))
        params = {"t": moment, "i": int(submission)}
        db.execute(text("update submissions set submitted_at = :t, started_at = :t where id = :i"), params)
        db.execute(text("update submission_values set submitted_at = :t where submission_id = :i"), params)
    db.commit()
`;

// The dashboard tables go with their organisation; this makes sure of it.
const EMPTY_TABLES = `
import sys
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names
names = list(_e2e_isolation_names(sys.argv[1]).values())
with system_session() as db:
    for table in ("dashboards", "saved_queries", "data_sources"):
        db.execute(
            text("DELETE FROM " + table + " WHERE organisation_id IN (SELECT id FROM organisations WHERE name IN :n)")
            .bindparams(bindparam("n", expanding=True)), {"n": names})
    db.commit()
`;

// ── the data ────────────────────────────────────────────────────────────────

const TAG = "e38live";
// text that is HTML, as an option somebody typed: it must only ever be text
const EVIL = `<b>Bold</b><img src=x onerror="window.__hit=1">`;

let world: World;
let form: MadeForm; // mood and score
let moodKey = "";
let northName = "";
let southName = "";
let units: { north: number; south: number };
let manager: Person; // submissions:read and dashboards:read, in North
let creator: Person; // makes forms, no submissions:read
let nobody: Person; // no dashboards permission
const extra: Person[] = [];
// A's admin signed in again once the units exist: the token lists the units under theirs
let adminAgain: Person;
const dashboardsMade: number[] = [];

// the dashboards made through the API
let main: any; // total responses, mood, by unit; filters on date and unit
let mixed: any; // a widget of `form` and one of the creator's own form
let creatorForm: MadeForm;
const MIXED_HIDDEN_TITLE = "Hidden title of the other form";
const MIXED_HIDDEN_LABEL = "Hidden label of a question filter";

const COUNT = [{ name: "n", agg: "count" }];
const queryOf = (formId: number, measures: object[], dimensions: object[] = []) => ({
  schema: "query/1.0", source: { type: "form", form_id: formId }, measures, dimensions, sort: [], limit: 1000,
});
const widgetOf = (id: string, [x, y, w, h]: number[], type: string, title: string, query: object) => ({
  id, x, y, w, h, chart: { schema: "chart/1.0", type, title, query },
});
async function makeDashboard(name: string, widgets: object[], filters: object[] = [], who: Person = world.admin): Promise<any> {
  const row = await ok(await who.api.post("/dashboards", {
    data: { name, visibility: "data", definition: { schema: "dashboard/1.0", widgets, filters } },
  }), 201);
  dashboardsMade.push(row.id);
  return row;
}

async function newUnit(name: string): Promise<number> {
  return (await ok(await world.admin.api.post("/units", {
    data: { name, organisation_id: world.fx.A.org_id, type: "department", parent_unit_id: world.fx.A.unit_id },
  }), 201)).id;
}

async function hireIn(key: string, unitId: number, roleId?: number): Promise<Person> {
  const username = `${TAG}_${key}_${world.run}`.toLowerCase();
  const email = `${username}@example.com`;
  await ok(await adminAgain.api.post("/employees", {
    data: {
      first_name: key, last_name: "Live", username, email, password: PASSWORD, unit_id: unitId,
      ...(roleId ? { role_id: roleId } : {}),
    },
  }), 201);
  // after the units: the token lists the units under theirs
  const person = await signIn(email);
  extra.push(person);
  return person;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  world = await World.open(browser, TAG);
  northName = `North ${world.run}`;
  southName = `South ${world.run}`;
  units = { north: await newUnit(northName), south: await newUnit(southName) };

  adminAgain = await signIn(world.fx.A.email);
  extra.push(adminAgain);
  const submit = await world.role(`Submitter ${world.run}`, ["forms:read"]);
  const reviewer = await world.role(`Reviewer ${world.run}`, ["submissions:read", "dashboards:read"]);
  const maker = await world.role(`Maker ${world.run}`, [
    "forms:read", "forms:create", "forms:update", "dashboards:read", "dashboards:update", "dashboards:delete",
  ]);
  const anna = await hireIn("Anna", units.north, submit);
  const sam = await hireIn("Sam", units.south, submit);
  manager = await hireIn("Mona", units.north, reviewer);
  creator = await hireIn("Cara", world.fx.A.unit_id, maker);
  nobody = await world.hire("Nader", "Nobody");

  const moodQuestion = `Mood ${world.run}`;
  const scoreQuestion = `Score ${world.run}`;
  form = await world.form({
    name: `Feedback ${world.run}`,
    fields: [
      { key: "q_mood", question: moodQuestion, type: "single_choice", options: ["Happy", "Sad", EVIL], order: 0 },
      { key: "q_score", question: scoreQuestion, type: "scale", order: 1 },
    ],
  });
  moodKey = form.key(moodQuestion);
  const answers = (mood: string, score: number) => ({ [form.f(moodQuestion)]: mood, [form.f(scoreQuestion)]: score });
  // five responses: three in North, two in South; two of them on 10 March
  const first = await world.respond(anna, form, answers("Happy", 5));
  const second = await world.respond(sam, form, answers("Sad", 2));
  await world.respond(anna, form, answers(EVIL, 4));
  await world.respond(sam, form, answers("Happy", 3));
  await world.respond(anna, form, answers("Happy", 4));
  await python(BACKDATE, `${first}=2026-03-10T10:00:00Z`, `${second}=2026-03-10T11:00:00Z`);

  // the creator's own form, answered by both
  creatorForm = made(await ok(await creator.api.post("/forms", {
    data: {
      name: `Creator form ${world.run}`, type: "questionnaire", submitter_type: ["employee"],
      fields: [{ key: "q_pick", question: "Pick", type: "single_choice", options: ["U", "V"], order: 0 }],
    },
  }), 201));
  const pick = creatorForm.f("Pick");
  await world.respond(anna, creatorForm, { [pick]: "U" });
  await world.respond(sam, creatorForm, { [pick]: "V" });

  main = await makeDashboard(`Main ${world.run}`, [
    widgetOf("w1", [0, 0, 4, 2], "kpi", "Total responses", queryOf(form.id, COUNT)),
    widgetOf("w2", [4, 0, 8, 4], "bar", "Mood", queryOf(form.id, COUNT, [{ field: `answers.${moodKey}` }])),
    widgetOf("w3", [0, 4, 12, 4], "bar", "By unit", queryOf(form.id, COUNT, [{ field: "unit" }])),
  ], [{ id: "f1", dimension: "submitted_at" }, { id: "f2", dimension: "unit" }]);
  mixed = await makeDashboard(`Mixed ${world.run}`, [
    widgetOf("w1", [0, 0, 6, 3], "kpi", MIXED_HIDDEN_TITLE, queryOf(form.id, COUNT)),
    widgetOf("w2", [6, 0, 6, 3], "kpi", "Creator chart", queryOf(creatorForm.id, COUNT)),
  ], [
    { id: "f1", dimension: "submitted_at", label: "Dates" },
    { id: "f2", dimension: `answers.${moodKey}`, label: MIXED_HIDDEN_LABEL },
  ]);
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(3 * 60_000);
  for (const person of extra) await person.api.dispose();
  if (world) {
    await python(EMPTY_TABLES, TAG).catch(() => undefined);
    await world.remove();
  }
});

// ── what a page is asked for ────────────────────────────────────────────────

/** A select inside a label: its name holds the options too, so it's found by the label's text. */
const selectOf = (within: Locator, label: string): Locator =>
  within.locator("label").filter({ hasText: label }).locator("select").first();

/** A table's rows as [cell, cell] lists, without the header and the button that opens a row's records. */
async function tableRows(table: Locator): Promise<string[][]> {
  await expect(table).toBeVisible();
  return table.getByRole("row").evaluateAll((rows) =>
    rows.slice(1).map((row) => Array.from(row.querySelectorAll("td")).filter((cell) => !cell.querySelector("button")).map((cell) => (cell.textContent ?? "").trim())));
}
const sorted = (rows: string[][]): string[][] => [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

async function showAsTable(page: Page, title: string, texts = V): Promise<Locator> {
  await page.getByRole("button", { name: filled(texts.widget.asTable, { name: title }), exact: true }).click();
  // until its own answer is there, the numbers of the one before stay
  await expect(widget(page, title).first()).toHaveAttribute("aria-busy", "false");
  return widget(page, title).getByRole("table");
}

const saveButton = (page: Page) => page.getByRole("button", { name: COMMON.save, exact: true });
const editButton = (page: Page) => page.getByRole("button", { name: COMMON.edit, exact: true });
const saved = (page: Page, id: number) =>
  page.waitForResponse((r) => r.url().endsWith(`/dashboards/${id}`) && r.request().method() === "PATCH");

test("builds a dashboard from a form with a live preview, saves it, and finds it again after a reload", async () => {
  const page = await world.page(world.admin, "/visualisation");
  const name = `Built ${world.run}`;
  await page.getByRole("button", { name: V.list.new, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: V.dialog.newTitle });
  await dialog.getByLabel(V.dialog.name, { exact: true }).fill(name);
  await dialog.getByRole("button", { name: COMMON.create, exact: true }).click();
  await page.waitForURL(/\/visualisation\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  dashboardsMade.push(id);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByText(V.dashboard.emptyCanEdit)).toBeVisible();

  await editButton(page).click();
  await expect(page.getByText(V.dashboard.emptyEditing)).toBeVisible();
  await page.getByRole("button", { name: V.dashboard.addChart, exact: true }).click();
  const editor = page.getByRole("dialog", { name: V.editor.titleNew });
  const preview = editor.getByRole("region", { name: V.editor.preview, exact: true });
  // nothing to draw before a form is chosen
  await expect(preview.getByText(V.editor.previewEmpty)).toBeVisible();
  await editor.locator("select").first().selectOption({ label: form.name });
  await expect(editor.getByRole("button", { name: V.chart.types.bar, exact: true })).toHaveAttribute("aria-pressed", "true");

  // the form is chosen: the chart starts from its first question, and the preview asks the API by itself
  const asked = (field: string) => page.waitForResponse((r) => {
    if (!r.url().endsWith("/dashboards/query") || r.request().method() !== "POST") return false;
    return r.request().postDataJSON()?.query?.dimensions?.[0]?.field === field;
  });
  const first = asked(`answers.${moodKey}`);
  await editor.locator("select").first().selectOption({ label: form.name });
  const answer = await (await first).json();
  const counts = Object.fromEntries(answer.rows.map((row: any) => [row[`answers.${moodKey}`], row[answer.columns.find((c: any) => c.kind === "measure").key]]));
  expect(counts, "what the preview was answered with").toEqual({ Happy: 3, Sad: 1, [EVIL]: 1 });
  expect(answer.scope).toBe("organisation");
  await expect(selectOf(editor, V.editor.groupBy)).toHaveValue(`answers.${moodKey}`);
  await expect(editor.getByRole("button", { name: V.chart.types.bar, exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(preview.getByRole("img", { name: new RegExp(`^${V.chart.types.bar}: `) })).toBeVisible();
  // a change shows at once: by unit
  const byUnit = asked("unit");
  await selectOf(editor, V.editor.groupBy).selectOption("unit");
  const byUnitAnswer = await (await byUnit).json();
  expect(Object.fromEntries(byUnitAnswer.rows.map((row: any) => [row.unit, row[byUnitAnswer.columns.find((c: any) => c.kind === "measure").key]]))).toEqual({ [units.north]: 3, [units.south]: 2 });
  await selectOf(editor, V.editor.groupBy).selectOption(`answers.${moodKey}`);

  // the title shows in the preview as it is typed
  await editor.locator("label").filter({ hasText: V.editor.chartTitle }).locator("input").fill("Mood now");
  await expect(preview.getByText("Mood now", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: V.editor.add, exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(widget(page, "Mood now").getByRole("img", { name: new RegExp(`^${V.chart.types.bar}: Mood now`) })).toBeVisible();
  await expect(page.getByText(V.dashboard.unsaved)).toBeVisible();

  const patch = saved(page, id);
  await saveButton(page).click();
  expect((await patch).status()).toBe(200);
  await expect(page.getByText(V.dashboard.saved)).toBeVisible();

  const stored = await ok(await world.admin.api.get(`/dashboards/${id}`));
  expect(stored.definition.widgets).toHaveLength(1);
  const chart = stored.definition.widgets[0].chart;
  expect([chart.type, chart.title, chart.query.source.form_id, chart.query.dimensions[0].field])
    .toEqual(["bar", "Mood now", form.id, `answers.${moodKey}`]);

  await page.reload();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  const table = await showAsTable(page, "Mood now");
  expect(sorted(await tableRows(table))).toEqual(sorted([["Happy", "3"], ["Sad", "1"], [EVIL, "1"]]));
});

test("filters a saved dashboard by date and by unit, and the filters live in the address", async () => {
  const page = await world.page(world.admin, `/visualisation/${main.id}`);
  const total = kpi(page, "Total responses");
  await expect(total).toHaveText("5");

  const filters = page.getByRole("region", { name: V.filters.title, exact: true });
  const name = V.fields.submitted_at;
  await filters.getByLabel(`${name}: ${V.filters.from}`, { exact: true }).fill("2026-03-10");
  await filters.getByLabel(`${name}: ${V.filters.to}`, { exact: true }).fill("2026-03-10");
  await expect(total).toHaveText("2");
  expect(new URL(page.url()).searchParams.get("submitted_at")).toBe("2026-03-10..2026-03-10");

  // a unit: the picker names only the units of the responses
  await filters.getByRole("button", { name: `${V.fields.unit}: ${V.filters.any}`, exact: true }).click();
  const list = filters.getByRole("group", { name: V.fields.unit, exact: true });
  await list.getByLabel(northName).check();
  await expect(total).toHaveText("1");
  expect(new URL(page.url()).searchParams.getAll("unit")).toEqual([String(units.north)]);
  await page.keyboard.press("Escape");

  // the same address, the same numbers
  await page.reload();
  await expect(kpi(page, "Total responses")).toHaveText("1");
  await expect(page.getByRole("region", { name: V.filters.title, exact: true })
    .getByLabel(`${name}: ${V.filters.from}`, { exact: true })).toHaveValue("2026-03-10");

  await page.getByRole("button", { name: V.filters.clear, exact: true }).click();
  await expect(kpi(page, "Total responses")).toHaveText("5");
  expect(new URL(page.url()).search).toBe("");
  // the other chart follows the filters too: South's two, with no unit filter
  const byUnit = await showAsTable(page, "By unit");
  expect(sorted(await tableRows(byUnit))).toEqual(sorted([[northName, "3"], [southName, "2"]]));
});

test("moves and resizes a chart with the buttons, and saves where it ended up", async () => {
  const grid = await makeDashboard(`Grid ${world.run}`, [
    widgetOf("w1", [0, 0, 4, 2], "kpi", "First", queryOf(form.id, COUNT)),
    widgetOf("w2", [4, 0, 8, 4], "kpi", "Second", queryOf(form.id, COUNT)),
  ]);
  const page = await world.page(world.admin, `/visualisation/${grid.id}`);
  await editButton(page).click();
  await page.getByRole("button", { name: filled(V.move.handle, { name: "First" }), exact: true }).click();
  const buttons = page.getByRole("group", { name: filled(V.move.title, { name: "First" }), exact: true });
  const place = buttons.getByRole("status");
  await expect(place).toHaveText(filled(V.move.place, { column: 1, row: 1, width: 4, height: 2 }));
  // at the edge: still there, and said to be unavailable
  await expect(buttons.getByRole("button", { name: V.move.up, exact: true })).toHaveAttribute("aria-disabled", "true");
  await expect(buttons.getByRole("button", { name: V.move.start, exact: true })).toHaveAttribute("aria-disabled", "true");

  await buttons.getByRole("button", { name: V.move.wider, exact: true }).click();
  await expect(place).toHaveText(filled(V.move.place, { column: 1, row: 1, width: 5, height: 2 }));
  await buttons.getByRole("button", { name: V.move.taller, exact: true }).click();
  await buttons.getByRole("button", { name: V.move.end, exact: true }).click();
  await expect(place).toHaveText(filled(V.move.place, { column: 2, row: 1, width: 5, height: 3 }));
  await buttons.getByRole("button", { name: V.move.narrower, exact: true }).click();
  await buttons.getByRole("button", { name: V.move.narrower, exact: true }).click();
  await expect(place).toHaveText(filled(V.move.place, { column: 2, row: 1, width: 3, height: 3 }));
  await buttons.getByRole("button", { name: V.move.shorter, exact: true }).click();
  await expect(place).toHaveText(filled(V.move.place, { column: 2, row: 1, width: 3, height: 2 }));

  const patch = saved(page, grid.id);
  await saveButton(page).click();
  expect((await patch).status()).toBe(200);
  const stored = await ok(await world.admin.api.get(`/dashboards/${grid.id}`));
  const [first, second] = ["w1", "w2"].map((id) => stored.definition.widgets.find((w: any) => w.id === id));
  expect({ x: first.x, y: first.y, w: first.w, h: first.h }, "the moved chart is where the page said").toEqual({ x: 1, y: 0, w: 3, h: 2 });
  expect(second.w, "the other is as it was").toBe(8);
  // and nothing lies over anything
  const over = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  expect(over(first, second), "no overlap").toBe(false);
});

test("the ready-made dashboard of a form, and 'Save as dashboard'", async () => {
  const page = await world.page(world.admin, "/visualisation");
  await page.getByRole("button", { name: V.list.readyMade, exact: true }).click();
  const picker = page.getByRole("dialog", { name: V.readyMade.pick });
  await picker.getByRole("searchbox", { name: V.readyMade.search }).fill(form.name);
  await picker.getByRole("link", { name: form.name }).click();
  await page.waitForURL(new RegExp(`/visualisation/form/${form.id}$`));
  await expect(page.getByRole("heading", { name: form.name, level: 1 })).toBeVisible();
  await expect(page.getByText(V.readyMade.subtitle)).toBeVisible();
  // its first chart counts the responses; a chart for each question follows
  await expect(kpi(page, "Number of responses")).toHaveText("5");
  await expect(widget(page, `Mood ${world.run}`)).toBeVisible();
  await expect(widget(page, `Score ${world.run}`).first()).toBeVisible();

  await page.getByRole("button", { name: V.readyMade.saveAs, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: V.readyMade.saveAs });
  const name = `Ready ${world.run}`;
  await dialog.getByLabel(V.dialog.name, { exact: true }).fill(name);
  await dialog.getByRole("button", { name: COMMON.save, exact: true }).click();
  await page.waitForURL(/\/visualisation\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  dashboardsMade.push(id);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  const stored = await ok(await world.admin.api.get(`/dashboards/${id}`));
  expect(stored.name).toBe(name);
  expect(stored.definition.widgets.length).toBeGreaterThanOrEqual(5);
  expect(stored.definition.filters.map((f: any) => f.dimension)).toContain("submitted_at");
  expect(stored.definition.widgets[0].chart.title).toBe("Number of responses");
  // each of its charts shows its number
  await expect(kpi(page, "Number of responses")).toHaveText("5");
});

test("a manager sees the numbers of their own unit only, and can change nothing", async () => {
  let reads: () => Promise<string> = async () => "";
  const page = await world.page(manager, `/visualisation/${main.id}`, {}, (p) => {
    reads = answersTo(p);
  });
  await expect(kpi(page, "Total responses")).toHaveText("3");
  await expect(page.getByText(V.dashboard.unitsOnly)).toBeVisible();
  await expect(editButton(page)).toHaveCount(0);

  const byUnit = await showAsTable(page, "By unit");
  expect(await tableRows(byUnit)).toEqual([[northName, "3"]]);
  const mood = await showAsTable(page, "Mood");
  expect(sorted(await tableRows(mood))).toEqual(sorted([["Happy", "2"], [EVIL, "1"], ["Sad", "0"]]));

  // the unit picker names North, never South
  const filters = page.getByRole("region", { name: V.filters.title, exact: true });
  await filters.getByRole("button", { name: `${V.fields.unit}: ${V.filters.any}`, exact: true }).click();
  const list = filters.getByRole("group", { name: V.fields.unit, exact: true });
  await expect(list.getByLabel(northName)).toBeVisible();
  await expect(list.getByLabel(southName)).toHaveCount(0);

  // nothing about South came over the wire, to this page or to a call of theirs
  const wire = await reads();
  expect(wire.includes(southName), "South's name in an answer").toBe(false);
  const asked = await ok(await manager.api.post("/dashboards/query", {
    data: { query: queryOf(form.id, COUNT, [{ field: "unit" }]), filters: [{ dimension: "unit", values: [units.south] }] },
  }));
  expect(asked.rows, "South as a global filter").toEqual([]);
  const own = await ok(await manager.api.post("/dashboards/query", { data: { query: queryOf(form.id, COUNT) } }));
  expect([own.scope, own.rows]).toEqual(["units", [{ n: 3 }]]);
});

test("the creator of a form sees a place where another form's chart is, and nothing of it", async () => {
  let reads: () => Promise<string> = async () => "";
  const page = await world.page(creator, `/visualisation/${mixed.id}`, {}, (p) => {
    reads = answersTo(p);
  });
  await expect(kpi(page, "Creator chart")).toHaveText("2");
  const locked = page.getByRole("region", { name: V.widget.locked, exact: true });
  await expect(locked).toHaveCount(1);
  await expect(locked.getByText(V.widget.lockedBody)).toBeVisible();
  await expect(editButton(page)).toHaveCount(0);
  // no title, no label of a filter, no key of the other form's question
  await expect(page.getByText(MIXED_HIDDEN_TITLE)).toHaveCount(0);
  await expect(page.getByText(MIXED_HIDDEN_LABEL)).toHaveCount(0);
  const wire = await reads();
  for (const secret of [MIXED_HIDDEN_TITLE, MIXED_HIDDEN_LABEL, moodKey, `Mood ${world.run}`]) {
    expect(wire.includes(secret), `"${secret}" in what the page was sent`).toBe(false);
  }
  const read = await ok(await creator.api.get(`/dashboards/${mixed.id}`));
  expect(read.definition.widgets[0]).toEqual({ id: "w1", x: 0, y: 0, w: 6, h: 3, locked: true });
  expect(read.can_edit).toBe(false);
  // and the chart that is locked can't be run by them
  const refused = await creator.api.post("/dashboards/query", { data: { query: queryOf(form.id, COUNT) } });
  expect([refused.status(), (await refused.json()).error]).toEqual([403, "results.view_denied"]);
});

test("a person with no dashboards permission gets the no-permission page and no sidebar entry", async () => {
  const entry = (page: Page) => page.getByRole("link", { name: enNavigation.visualisation, exact: true });
  const denied = await world.page(nobody, "/visualisation");
  await expect(denied.getByText(COMMON.accessDeniedTitle)).toBeVisible();
  await expect(entry(denied)).toHaveCount(0);
  await expect(denied.getByRole("button", { name: V.list.new })).toHaveCount(0);
  const one = await world.page(nobody, `/visualisation/${main.id}`);
  await expect(one.getByText(COMMON.accessDeniedTitle)).toBeVisible();
  await expect(one.getByText("Total responses")).toHaveCount(0);

  const allowed = await world.page(manager, "/visualisation");
  await expect(allowed.getByRole("heading", { name: V.list.title, level: 1 })).toBeVisible();
  await expect(entry(allowed)).toBeVisible();
  // a manager can look, not make: no "New dashboard"
  await expect(allowed.getByRole("button", { name: V.list.new })).toHaveCount(0);
  await expect(allowed.getByRole("link", { name: filled(V.list.open, { name: main.name }) })).toBeVisible();
});

test("in Arabic the page reads right to left, the numbers keep Latin digits", async () => {
  const list = await world.page(world.admin, "/visualisation", { lang: "ar" });
  await expect(list.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(list.getByRole("heading", { name: AR.list.title, level: 1 })).toBeVisible();
  await expect(list.getByRole("button", { name: AR.list.new, exact: true })).toBeVisible();

  const page = await world.page(world.admin, `/visualisation/${main.id}`, { lang: "ar" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(kpi(page, "Total responses")).toHaveText("5");
  const filters = page.getByRole("region", { name: AR.filters.title, exact: true });
  await expect(filters).toBeVisible();
  await filters.getByLabel(`${AR.fields.submitted_at}: ${AR.filters.from}`, { exact: true }).fill("2026-03-10");
  await filters.getByLabel(`${AR.fields.submitted_at}: ${AR.filters.to}`, { exact: true }).fill("2026-03-10");
  await expect(kpi(page, "Total responses")).toHaveText("2");
  // a table reads from the right: its first column is at the right edge of the chart's frame
  const table = await showAsTable(page, "By unit", AR);
  const rows = await tableRows(table);
  expect(sorted(rows)).toEqual(sorted([[northName, "1"], [southName, "1"]]));
  const first = (await table.getByRole("columnheader").first().boundingBox())!;
  const last = (await table.getByRole("columnheader").last().boundingBox())!;
  expect(first.x, "the first column is on the right").toBeGreaterThan(last.x);
  await expectNoSidewaysScroll(page, "the Arabic dashboard");
});

test("on a phone the charts are one column, to look at, and the page doesn't scroll sideways", async () => {
  const page = await world.page(world.admin, `/visualisation/${main.id}`, { size: "phone" });
  await expect(kpi(page, "Total responses")).toHaveText("5");
  const boxes: { x: number; y: number; height: number }[] = [];
  for (const title of ["Total responses", "Mood", "By unit"]) {
    await expect(widget(page, title)).toBeVisible();
    boxes.push((await widget(page, title).boundingBox())!);
  }
  // one column, in reading order (by row, then column)
  for (const [i, box] of boxes.entries()) {
    expect(Math.abs(box.x - boxes[0].x), `chart ${i} is in the same column`).toBeLessThan(2);
    if (i > 0) expect(box.y, `chart ${i} is below chart ${i - 1}`).toBeGreaterThan(boxes[i - 1].y + boxes[i - 1].height - 2);
  }
  // a phone only looks
  await expect(editButton(page)).toHaveCount(0);
  await expectNoSidewaysScroll(page, "the dashboard on a phone");
  const list = await world.page(world.admin, "/visualisation", { size: "phone" });
  await expect(list.getByRole("heading", { name: V.list.title, level: 1 })).toBeVisible();
  await expectNoSidewaysScroll(list, "the list on a phone");
});

test("an option written as HTML is text everywhere it is shown", async () => {
  const hit = async (page: Page) => page.evaluate(() => (window as any).__hit);
  const page = await world.page(world.admin, `/visualisation/${main.id}`);
  const mood = widget(page, "Mood");
  await expect(mood.getByRole("img", { name: new RegExp(`^${V.chart.types.bar}: Mood`) })).toBeVisible();
  // the chart draws no element out of it
  await expect(mood.locator("b, img[src='x']")).toHaveCount(0);
  const table = await showAsTable(page, "Mood");
  expect(sorted(await tableRows(table))).toContainEqual([EVIL, "1"]);
  await expect(mood.locator("b, img[src='x']")).toHaveCount(0);
  // in the filter and the ready-made dashboard too
  const filters = page.getByRole("region", { name: V.filters.title, exact: true });
  expect(await filters.locator("b, img[src='x']").count()).toBe(0);
  expect(await hit(page), "a handler of the option's text ran").toBeUndefined();
  const ready = await world.page(world.admin, `/visualisation/form/${form.id}`);
  await expect(widget(ready, `Mood ${world.run}`)).toBeVisible();
  await expect(ready.locator("b, img[src='x']")).toHaveCount(0);
  const readyTable = await showAsTable(ready, `Mood ${world.run}`);
  expect(sorted(await tableRows(readyTable))).toContainEqual([EVIL, "1"]);
  expect(await hit(ready), "a handler ran on the ready-made page").toBeUndefined();
});

test("two tabs: the one that saves second is told, and loads the newest", async () => {
  const conflict = await makeDashboard(`Conflict ${world.run}`, []);
  const url = `/visualisation/${conflict.id}`;
  const one = await world.page(world.admin, url);
  const two = await world.page(world.admin, url);
  await expect(one.getByRole("heading", { name: conflict.name, level: 1 })).toBeVisible();
  await expect(two.getByRole("heading", { name: conflict.name, level: 1 })).toBeVisible();
  await editButton(one).click();
  await editButton(two).click();

  await one.getByLabel(V.dashboard.name, { exact: true }).fill(`First tab ${world.run}`);
  const done = saved(one, conflict.id);
  await saveButton(one).click();
  expect((await done).status()).toBe(200);
  await expect(one.getByText(V.dashboard.saved)).toBeVisible();

  await two.getByLabel(V.dashboard.name, { exact: true }).fill(`Second tab ${world.run}`);
  const late = saved(two, conflict.id);
  await saveButton(two).click();
  expect((await late).status()).toBe(409);
  const alert = two.getByRole("alert").filter({ hasText: V.dashboard.conflict });
  await expect(alert).toBeVisible();
  await expect(saveButton(two)).toBeDisabled();
  // what was kept is the first tab's
  expect((await ok(await world.admin.api.get(`/dashboards/${conflict.id}`))).name).toBe(`First tab ${world.run}`);

  // loading the newest drops the edits, so it asks first: keeping them changes nothing
  const reload = alert.getByRole("button", { name: V.dashboard.reload, exact: true });
  const asks = two.getByRole("alertdialog", { name: V.dashboard.discardTitle });
  await reload.click();
  await asks.getByRole("button", { name: V.dashboard.keep, exact: true }).click();
  await expect(asks).toHaveCount(0);
  await expect(two.getByRole("heading", { name: `Second tab ${world.run}`, level: 1 })).toBeVisible();
  await reload.click();
  await asks.getByRole("button", { name: V.dashboard.discard, exact: true }).click();
  await expect(two.getByRole("heading", { name: `First tab ${world.run}`, level: 1 })).toBeVisible();
  await expect(editButton(two)).toBeVisible();
  expect((await ok(await world.admin.api.get(`/dashboards/${conflict.id}`))).name).not.toBe(`Second tab ${world.run}`);
});

test("a dashboard is deleted from the list, and the list says so", async () => {
  const doomed = await makeDashboard(`Doomed ${world.run}`, []);
  const page = await world.page(world.admin, "/visualisation");
  await page.getByRole("searchbox", { name: V.list.search }).fill(`Doomed ${world.run}`);
  await expect(page.getByRole("link", { name: filled(V.list.open, { name: doomed.name }) })).toBeVisible();
  await page.getByRole("button", { name: filled(V.list.delete, { name: doomed.name }), exact: true }).click();
  await page.getByRole("alertdialog", { name: V.list.deleteTitle }).getByRole("button", { name: COMMON.delete, exact: true }).click();
  await expect(page.getByText(V.list.deleted)).toBeVisible();
  await expect(page.getByText(V.list.emptyFiltered)).toBeVisible();
  const gone = await world.admin.api.get(`/dashboards/${doomed.id}`);
  expect(gone.status()).toBe(404);
  // another organisation's admin can't open it either
  const other = await world.stranger.api.get(`/dashboards/${main.id}`);
  expect([other.status(), (await other.json()).error]).toEqual([404, "dashboards.not_found"]);
});
