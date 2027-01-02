import { readFile } from "node:fs/promises";
import path from "node:path";

import { test, type Page } from "@playwright/test";

import arVisualisation from "../messages/ar/visualisation.json";
import enResults from "../messages/en/results.json";
import enVisualisation from "../messages/en/visualisation.json";
import { NO_FILTERS } from "../utils/results/filters";
import { toMetricFilters } from "../utils/results/metric-filters";
import { csvCell, csvName } from "../utils/visualisation/csv";
import { expectNoSidewaysScroll, ok, type MadeForm } from "./forms-e29";
import { PASSWORD } from "./users";
import { expect, filled, python, signIn, TEXT, widget, World, type Person } from "./workflows-e37";

// E4.8 and E4.9 in the browser: the charts of a form's results and its metrics;
// CSV, PNG and PDF; a link; a schedule and its snapshot, in English and Arabic.
// What the API refuses is in e2e/dashboards-e48-e49-curl.sh. In throwaway
// organisations (tag e48). With E48_SHOTS=<folder> it keeps pictures, and the files.

/* eslint-disable @typescript-eslint/no-explicit-any */
test.describe.configure({ mode: "default" });
test.setTimeout(2 * 60_000);

const V = enVisualisation;
const R = enResults;
const AR = arVisualisation;
const COMMON = TEXT.en.common;
const SHOTS = process.env.E48_SHOTS;

test.describe("without a browser", () => {
  test("a cell of a CSV can't be run by a spreadsheet", () => {
    for (const text of ["=1+1", "+1", "-1", "@x", " =1", "\t=1"]) expect(csvCell(text).replace(/^"/, ""), text).toMatch(/^'/);
    expect(csvCell(-1.5)).toBe("-1.5");
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell(null)).toBe("");
    expect(csvName("a/b:*?\n c")).toBe("a b c.csv");
    expect(csvName("//")).toBe("chart.csv");
  });
  test("a metric takes the filters of the results", () => {
    expect(toMetricFilters(NO_FILTERS)).toEqual({ filters: [], rule: null, left: false });
    expect(toMetricFilters({ ...NO_FILTERS, unit: "3", status: "late", from: "2027-01-01", minScore: "50" })).toEqual({
      filters: [{ dimension: "unit", values: [3] }, { dimension: "status", values: ["late"] }, { dimension: "submitted_at", from: "2027-01-01" }],
      rule: { and: [{ ">=": [{ var: "score" }, 50] }] }, left: false,
    });
    expect(toMetricFilters({ ...NO_FILTERS, status: "in_progress" })).toMatchObject({ filters: [], left: true });
  });
});

test.describe("in the browser", () => {
  let world: World;
  let form: MadeForm;
  let admin: Person;
  let viewer: Person; // in Cairo: submissions and dashboards
  let board: any;
  const people: Person[] = [];
  const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
  };
  const saved = async (page: Page, press: () => Promise<unknown>, keep?: string) => {
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 90_000 }), press()]);
    if (SHOTS && keep) await download.saveAs(path.join(SHOTS, keep));
    return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
  };

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    world = await World.open(browser, "e48");
    const units: number[] = [];
    for (const name of ["Cairo", "Riyadh"]) {
      units.push((await ok(await world.admin.api.post("/units", {
        data: { name, organisation_id: world.fx.A.org_id, type: "branch", parent_unit_id: world.fx.A.unit_id },
      }), 201)).id);
    }
    admin = await signIn(world.fx.A.email);
    people.push(admin);
    const reader = await world.role(`Reader ${world.run}`, ["forms:read", "submissions:read", "dashboards:read"]);
    const hire = async (first: string, unit: number) => {
      const username = `e48_${first}_${world.run}`.toLowerCase();
      await ok(await admin.api.post("/employees", {
        data: { first_name: first, last_name: "Sent", username, email: `${username}@example.com`, password: PASSWORD, unit_id: unit, role_id: reader },
      }), 201);
      const person = await signIn(`${username}@example.com`);
      people.push(person);
      return person;
    };
    viewer = await hire("Vera", units[0]);
    const other = await hire("Omar", units[1]);
    form = await world.form({
      name: `Visits ${world.run}`,
      sections: [{ id: 1, title: "About us", order: 0 }, { id: 2, title: "More", order: 1 }],
      fields: [
        { key: "rec", question: "Would you recommend us?", type: "nps", order: 0, section_id: 1 },
        { key: "colour", question: "Colour", type: "single_choice", options: ["=Red", "Blue"], order: 1, section_id: 1 },
        { key: "why", question: "Why?", type: "text", order: 0, section_id: 2 },
      ],
    });
    const given: [Person, number, string][] = [[viewer, 10, "=Red"], [viewer, 9, "Blue"], [other, 3, "Blue"], [other, 2, "Blue"]];
    for (const [who, points, colour] of given) {
      await world.respond(who, form, { [form.f("Would you recommend us?")]: points, [form.f("Colour")]: colour, [form.f("Why?")]: "Because" });
    }
    const query = (dimensions: string[]) => ({
      schema: "query/1.0", source: { type: "form", form_id: form.id }, measures: [{ name: "n", agg: "count" }],
      dimensions: dimensions.map((field) => ({ field })), sort: [], limit: 1000,
    });
    const at = (i: number, type: string, title: string, dimensions: string[]) => ({
      id: `w${i}`, x: (i % 2) * 6, y: Math.floor(i / 2) * 4, w: 6, h: 4, chart: { schema: "chart/1.0", type, title, query: query(dimensions) },
    });
    board = await ok(await admin.api.post("/dashboards", {
      data: {
        name: `Board ${world.run}`, visibility: "private",
        definition: {
          schema: "dashboard/1.0", filters: [{ id: "u", dimension: "unit" }],
          widgets: [at(0, "kpi", "All", []), at(1, "bar", "Colours", [`answers.${form.key("Colour")}`]), at(2, "bar", "Units", ["unit"]), at(3, "table", "Table", ["unit"])],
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

  test("the charts of the results are chosen, and a metric is added", async () => {
    const page = await world.page(admin, `/form/${form.id}/results`);
    const colour = page.getByRole("region", { name: "Colour", exact: true });
    await expect(colour.getByRole("listitem")).toHaveCount(2);
    await page.getByRole("button", { name: R.charts.choose }).click();
    const dialog = page.getByRole("dialog", { name: R.charts.title });
    const question = dialog.getByRole("group", { name: "Colour", exact: true });
    await question.getByLabel(R.charts.kinds.bar).uncheck();
    await question.getByLabel(R.charts.kinds.pie).check();
    await question.getByLabel(R.charts.kinds.table).check();
    await dialog.getByRole("checkbox", { name: "More", exact: true }).uncheck();
    await dialog.getByRole("button", { name: COMMON.save, exact: true }).click();
    await expect(page.getByText(R.charts.saved)).toBeVisible();
    await expect(colour.locator("canvas, svg[role=img], [role=img] svg").first()).toBeVisible();
    await expect(colour.getByRole("table", { name: "Colour", exact: true }).first().getByRole("row").nth(2)).toContainText("75%");
    await expect(page.getByRole("region", { name: "Why?", exact: true })).toHaveCount(0);

    await page.getByText(V.calculated.title, { exact: true }).click();
    await page.getByRole("button", { name: V.calculated.new, exact: true }).click();
    const making = page.getByRole("dialog", { name: V.calculated.new });
    await making.getByLabel(V.calculated.name, { exact: true }).fill("Twice");
    await making.getByRole("textbox", { name: V.calculated.formula }).fill("A * 2");
    await making.getByRole("button", { name: COMMON.save, exact: true }).click();
    const metrics = page.getByRole("region", { name: R.metrics.title });
    await expect(metrics.getByRole("listitem").filter({ hasText: "Twice" }).first()).toContainText("8");
    await shot(page, "results");

    // kept, for whoever sees the results, and on the ready-made dashboard
    const theirs = await world.page(viewer, `/form/${form.id}/results`, { size: "phone" });
    await expect(theirs.getByRole("region", { name: "Colour", exact: true }).getByRole("table", { name: "Colour", exact: true }).first()).toBeVisible();
    await expect(theirs.getByRole("button", { name: R.charts.choose })).toHaveCount(0);
    await expect(theirs.getByRole("region", { name: R.metrics.title }).getByRole("listitem").filter({ hasText: "Twice" }).first()).toContainText("4");
    await expectNoSidewaysScroll(theirs, "results on a phone");
    const made = await ok(await viewer.api.get(`/dashboards/ready-made/${form.id}`));
    expect(made.definition.widgets.filter((w: any) => w.chart.title === "Colour").map((w: any) => w.chart.type)).toEqual(["pie", "table"]);
  });

  test("a chart as CSV, and the dashboard as PNG and PDF", async () => {
    const page = await world.page(admin, `/visualisation/${board.id}`);
    await expect(widget(page, "Table").getByRole("cell", { name: "Cairo", exact: true })).toBeVisible();
    const csv = await saved(page, () => page.getByRole("button", { name: filled(V.widget.csv, { name: "Colours" }), exact: true }).click());
    expect(csv.name).toBe("Colours.csv");
    expect(csv.bytes.toString("utf8").replace(/^\uFEFF/, "").trim().split("\r\n").slice(1).sort()).toEqual(["'=Red,1", "Blue,3"]);
    const button = (format: string) => page.getByRole("button", { name: filled(V.export.as, { format }), exact: true });
    const png = await saved(page, () => button("PNG").click(), "admin-en.png");
    expect(png.bytes.subarray(1, 4).toString()).toBe("PNG");
    expect(png.bytes.readUInt32BE(16)).toBe(2560);
    await expect(button("PDF")).toBeEnabled();
    const pdf = await saved(page, () => button("PDF").click(), "admin.pdf");
    expect(pdf.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.bytes.toString("latin1").match(/\/Type\s*\/Page\b/g), "one page, as tall as the dashboard").toHaveLength(1);
    await shot(page, "dashboard");
  });

  test("a link opens it for a colleague, with their own numbers, until it is taken back", async () => {
    expect((await viewer.api.get(`/dashboards/${board.id}`)).status()).toBe(404);
    const page = await world.page(admin, `/visualisation/${board.id}`);
    await page.getByRole("button", { name: V.dashboard.links, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: V.links.title });
    await dialog.getByRole("button", { name: V.links.create }).click();
    await expect(dialog.getByRole("listitem")).toHaveCount(1);
    await shot(page, "links");
    const [link] = (await ok(await admin.api.get(`/dashboards/${board.id}/links`))).items;

    const theirs = await world.page(viewer, `/visualisation/shared/${link.token}`);
    await expect(theirs.getByText(V.shared.note)).toBeVisible();
    await expect(widget(theirs, "All")).toContainText("2");
    await expect(widget(theirs, "Table").getByRole("cell", { name: "Riyadh" })).toHaveCount(0);
    await expect(theirs.getByRole("button", { name: V.dashboard.share, exact: true })).toHaveCount(0);

    await dialog.getByRole("listitem").getByRole("button").last().click();
    await page.getByRole("button", { name: V.links.revokeIt, exact: true }).click();
    await expect(dialog.getByText(V.links.none)).toBeVisible();
    await theirs.reload();
    await expect(theirs.getByRole("heading", { name: V.shared.goneTitle })).toBeVisible();
  });

  test("a schedule sends each person a snapshot of their own", async () => {
    const page = await world.page(admin, `/visualisation/${board.id}`);
    await page.getByRole("button", { name: V.dashboard.schedule, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: V.schedules.title });
    await dialog.getByRole("button", { name: V.schedules.add }).click();
    await dialog.getByLabel(V.schedules.period).selectOption("all");
    await shot(page, "schedule");
    await dialog.getByRole("button", { name: COMMON.save, exact: true }).click();
    await expect(dialog.getByRole("listitem").first()).toContainText(filled(V.schedules.to, { names: "" }).trim());
    const [schedule] = (await ok(await admin.api.get(`/dashboards/${board.id}/schedules`))).items;
    await ok(await admin.api.put(`/dashboards/${board.id}/schedules/${schedule.id}`, {
      data: { frequency: "daily", day: null, hour: 8, period: "all", recipient_ids: [admin.id, viewer.id], is_active: true },
    }));
    // the viewer can't open it yet: the dialog says that somebody gets nothing, and not who
    const again = await world.page(admin, `/visualisation/${board.id}`);
    const warned = async (count: number) => {
      await again.reload();
      await again.getByRole("button", { name: V.dashboard.schedule, exact: true }).click();
      const list = again.getByRole("dialog", { name: V.schedules.title }).getByRole("listitem");
      await expect(list).toHaveCount(1);
      await expect(list.getByText(V.schedules.someSkipped)).toHaveCount(count);
    };
    await warned(1);
    await shot(again, "skipped");
    const sharing = await ok(await admin.api.get(`/dashboards/${board.id}/sharing`));
    await ok(await admin.api.put(`/dashboards/${board.id}/sharing`, {
      headers: { "If-Match": sharing.etag }, data: { visibility: "private", shares: [{ kind: "employee", id: viewer.id }] },
    }));
    await warned(0);
    const taken = JSON.parse(await python(
      `
import json, sys
import models
from sqlalchemy import text
from db import system_session
from modules.dashboards import snapshots
schedule, org = int(sys.argv[1]), int(sys.argv[2])
with system_session() as db:
    db.execute(text("update dashboard_schedules set next_run_at = now() - interval '1 minute' where id = :i"), {"i": schedule})
    db.commit()
snapshots.start_all([(schedule, org)])
with system_session() as db:
    ids = dict(db.execute(text("select recipient_id, id from dashboard_snapshots where schedule_id = :i"), {"i": schedule}).tuples().all())
snapshots.take_all([(i, org) for i in ids.values()])
print(json.dumps(ids))
`, schedule.id, world.fx.A.org_id,
    ));
    const theirs = await world.page(viewer, `/visualisation/snapshots/${taken[viewer.id]}`, { lang: "ar", size: "phone" });
    await expect(widget(theirs, "All")).toContainText("2");
    await expectNoSidewaysScroll(theirs, "a snapshot on a phone in Arabic");
    await shot(theirs, "snapshot-ar");
    const mine = await world.page(admin, `/visualisation/snapshots/${taken[admin.id]}`);
    await expect(widget(mine, "All")).toContainText("4");
    const not = await world.page(admin, `/visualisation/snapshots/${taken[viewer.id]}`, { lang: "ar" });
    await expect(not.getByRole("heading", { name: AR.snapshot.goneTitle })).toBeVisible();
  });

  test("a file holds the numbers of who asked for it, in their language", async () => {
    const page = await world.page(viewer, `/visualisation/${board.id}`, { lang: "ar" });
    await expect(widget(page, "All")).toContainText("2");
    const png = await saved(page, () => page.getByRole("button", { name: filled(AR.export.as, { format: "PNG" }), exact: true }).click(), "viewer-ar.png");
    expect(png.bytes.subarray(1, 4).toString()).toBe("PNG");
  });
});
