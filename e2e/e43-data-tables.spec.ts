import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { test, type Locator, type Page } from "@playwright/test";

import arCommon from "../messages/ar/common.json";
import arData from "../messages/ar/dataTables.json";
import enCommon from "../messages/en/common.json";
import enData from "../messages/en/dataTables.json";
import enImports from "../messages/en/imports.json";
import enNavigation from "../messages/en/navigation.json";
import { expectNoSidewaysScroll, ok } from "./forms-e29";
import { AGAIN, answerTo, expect, filled, World, type Person } from "./workflows-e37";
import { API_URL } from "./users";

// E4.3 in the browser: data tables. Create with every column type, rows and a
// link, filters and sorting, design changes, the "workflows use this" warning
// (its replies mocked), export and import, a role that may only read, Arabic
// and phone width. The API's own rules are in e2e/data-tables-curl.sh.
//
// All in throwaway organisations (the isolation fixture, tag e43data), removed
// at the end. The tests share the tables the first one makes: they run in order.

test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);

const API_DIR = path.resolve(__dirname, "../../cx-api");
const PYTHON = process.env.E2E_API_PYTHON
  ?? path.join(API_DIR, process.platform === "win32" ? "venv/Scripts/python.exe" : "venv/bin/python");

// e2e:isolation --remove leaves these; only for organisations that are gone
const FORGET_EVENTS = `
import sys
from sqlalchemy import bindparam, text
from db import system_session
with system_session() as db:
    db.execute(text(
        "DELETE FROM event_outbox e WHERE e.organisation_id IN :ids "
        "AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = e.organisation_id)"
    ).bindparams(bindparam("ids", expanding=True)), {"ids": [int(a) for a in sys.argv[1:]]})
    db.commit()
`;

async function python(code: string, ...args: string[]): Promise<void> {
  await promisify(execFile)(PYTHON, ["-c", code, ...args], {
    cwd: API_DIR, encoding: "utf8", timeout: 120_000, env: { ...process.env, PYTHONUTF8: "1" },
  });
}

// a workbook from rows of cells, the first of them the headers
const WORKBOOK = `
import json, sys
from openpyxl import Workbook
book = Workbook()
for row in json.loads(sys.argv[2]):
    book.active.append(row)
book.save(sys.argv[1])
`;

const D = enData;
const CORS = { "access-control-allow-origin": "http://localhost:3000", "access-control-allow-credentials": "true" };

let world: World;
let reader: Person;
let outsider: Person; // holds nothing of data tables
let readerRole: string;
let suppliers: number;
let acme: number;
let table: number;

const tableName = () => `Orders ${world.run}`;
const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const columnGroup = (scope: Page | Locator, number: number) =>
  scope.getByRole("group", { name: filled(D.columns.group, { number }), exact: true });
const rowsOf = (page: Page) => page.locator("tbody tr");
const read = async (id: number) => ok(await world.admin.api.get(`/data-tables/${id}`, AGAIN));
const apiRows = async (id: number) =>
  (await ok(await world.admin.api.get(`/data-tables/${id}/rows?limit=100`, AGAIN))).items as { id: number; data: Record<string, unknown> }[];

async function fillColumn(group: Locator, key: string, label: string, type: keyof typeof D.types) {
  await group.getByLabel(D.columns.key, { exact: true }).fill(key);
  await group.getByLabel(D.columns.label, { exact: true }).fill(label);
  await group.getByRole("combobox", { name: D.columns.type, exact: true }).selectOption(type);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  world = await World.open(browser, "e43data");
  readerRole = `Readers ${world.run}`;
  const role = await world.role(readerRole, ["data_tables:read"]);
  reader = await world.hire("Rana", "Reader", { role_id: role });
  outsider = await world.hire("Omar", "Outside", { role_id: await world.role(`Forms only ${world.run}`, ["forms:read"]) });
  // the reader isn't in this one's access: its names stay hidden from them
  suppliers = (await ok(await world.admin.api.post("/data-tables", {
    data: {
      name: `Suppliers ${world.run}`,
      definition: { schema: "table/1.0", columns: [{ key: "name", label: "Name", type: "text", required: true }] },
    },
  }), 201)).id;
  acme = (await ok(await world.admin.api.post(`/data-tables/${suppliers}/rows`, { data: { data: { name: "Acme Supplies" } } }), 201)).id;
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(5 * 60_000);
  if (!world) return;
  await world.remove();
  await python(FORGET_EVENTS, String(world.fx.A.org_id), String(world.fx.B.org_id));
});

test("creates a table with a column of each type, and says what is missing first", async () => {
  const page = await world.page(world.admin, "/data");
  await expect(page.getByRole("link", { name: enNavigation.dataTables })).toBeVisible();
  await button(page, D.list.new).click();
  const dialog = page.getByRole("dialog", { name: D.create.title });
  await button(dialog, D.create.submit).click();
  await expect(dialog.getByRole("alert")).toHaveText(D.problems.nameRequired);
  await dialog.getByLabel(D.design.name, { exact: true }).fill(tableName());
  await dialog.getByLabel(D.design.description, { exact: true }).fill("What we order");
  await button(dialog, D.create.submit).click();
  await expect(dialog.getByRole("alert")).toHaveText(D.problems.keyInvalid);

  const columns = [
    ["title", "Title", "text"], ["amount", "Amount", "number"], ["paid", "Paid", "boolean"],
    ["due", "Due", "date"], ["seen", "Seen", "datetime"], ["supplier", "Supplier", "link"],
  ] as const;
  for (const [i, [key, label, type]] of columns.entries()) {
    if (i > 0) await button(dialog, D.columns.add).click();
    await fillColumn(columnGroup(dialog, i + 1), key, label, type);
  }
  await columnGroup(dialog, 1).getByRole("checkbox", { name: D.columns.required }).check();
  await button(dialog, D.create.submit).click();
  await expect(dialog.getByRole("alert")).toHaveText(D.problems.targetRequired);
  await columnGroup(dialog, 6).getByRole("combobox", { name: D.columns.target }).selectOption(String(suppliers));
  await dialog.getByRole("group", { name: D.access.read }).getByRole("checkbox", { name: readerRole }).check();
  await button(dialog, D.create.submit).click();
  await page.waitForURL(/\/data\/\d+$/);
  table = Number(page.url().split("/").pop());
  await expect(page.getByRole("heading", { level: 1, name: tableName() })).toBeVisible();

  const saved = await read(table);
  expect(saved.definition.columns.map((c: { key: string; type: string }) => [c.key, c.type]))
    .toEqual(columns.map(([key, , type]) => [key, type]));
  expect(saved.definition.columns[0].required).toBe(true);
  expect(saved.definition.columns[5].table_id).toBe(suppliers);
  expect(saved.definition.access.read).toHaveLength(1);
});

test("adds, edits and deletes rows with typed inputs and a link", async () => {
  const page = await world.page(world.admin, `/data/${table}`);
  await expect(page.getByText(D.rows.none)).toBeVisible();
  await button(page, D.rows.add).click();
  const dialog = page.getByRole("dialog", { name: D.rows.addTitle });
  await button(dialog, enCommon.save).click();
  await expect(dialog.getByRole("alert")).toHaveText(filled(D.rows.required, { column: "Title" }));
  await dialog.locator("#row-col-title").fill("Paper");
  await dialog.locator("#row-col-amount").fill("twelve");
  await button(dialog, enCommon.save).click();
  await expect(dialog.getByRole("alert")).toHaveText(filled(D.rows.invalid, { column: "Amount" }));
  await dialog.locator("#row-col-amount").fill("12.5");
  await dialog.locator("#row-col-paid").selectOption("true");
  await dialog.locator("#row-col-due").fill("2026-03-09");
  await dialog.locator("#row-col-seen").fill("2026-03-04T10:30");
  await dialog.locator("#row-col-supplier").click();
  await dialog.getByRole("searchbox", { name: D.link.search }).fill("Acme");
  await button(dialog, filled(D.link.named, { name: "Acme Supplies", id: acme })).click();
  await button(dialog, enCommon.save).click();
  await expect(page.getByText(D.rows.added)).toBeVisible();
  await expect(rowsOf(page)).toHaveCount(1);
  for (const text of ["Paper", "12.5", D.cell.yes, "Acme Supplies"]) await expect(rowsOf(page).first()).toContainText(text);

  const [made] = await apiRows(table);
  expect(made.data).toMatchObject({ title: "Paper", amount: 12.5, paid: true, due: "2026-03-09", supplier: acme });

  await button(page, filled(D.rows.editRow, { id: made.id })).click();
  const edit = page.getByRole("dialog", { name: filled(D.rows.editTitle, { id: made.id }) });
  await edit.locator("#row-col-amount").fill("20");
  await edit.locator("#row-col-due").fill("");
  const sent = page.waitForRequest((r) => r.method() === "PATCH" && r.url().includes(`/rows/${made.id}`));
  await button(edit, enCommon.save).click();
  // only what was touched
  expect((await sent).postDataJSON()).toEqual({ data: { amount: 20, due: null } });
  await expect(page.getByText(D.rows.saved)).toBeVisible();
  expect((await apiRows(table))[0].data).toMatchObject({ amount: 20, seen: made.data.seen });

  for (const data of [{ title: "Toner", amount: 80, paid: false }, { title: "Chairs", amount: 300 }]) {
    await ok(await world.admin.api.post(`/data-tables/${table}/rows`, { data: { data } }), 201);
  }
  await page.reload();
  await expect(rowsOf(page)).toHaveCount(3);
  const chairs = (await apiRows(table)).find((r) => r.data.title === "Chairs")!;
  await button(page, filled(D.rows.deleteRow, { id: chairs.id })).click();
  await answerTo(page, D.rows.deleteTitle, enCommon.delete).click();
  await expect(page.getByText(D.rows.deleted)).toBeVisible();
  await expect(rowsOf(page)).toHaveCount(2);
});

test("filters by a number and a linked row, and sorts", async () => {
  const page = await world.page(world.admin, `/data/${table}`);
  const filters = page.getByRole("form", { name: D.filters.title });
  await expect(rowsOf(page)).toHaveCount(2);
  await filters.getByRole("combobox", { name: D.filters.column }).selectOption("amount");
  await filters.getByRole("combobox", { name: D.filters.op }).selectOption("gt");
  await button(filters, D.filters.add).click();
  await expect(page.getByRole("alert").filter({ hasText: D.filters.valueNeeded })).toBeVisible();
  await filters.locator("#filter-value").fill("50");
  await button(filters, D.filters.add).click();
  await expect(rowsOf(page)).toHaveCount(1);
  await expect(rowsOf(page)).toContainText("Toner");
  await button(page, D.filters.clear).click();
  await expect(rowsOf(page)).toHaveCount(2);

  await filters.getByRole("combobox", { name: D.filters.column }).selectOption("supplier");
  await filters.locator("#filter-value").click();
  await button(filters, filled(D.link.named, { name: "Acme Supplies", id: acme })).click();
  await button(filters, D.filters.add).click();
  await expect(rowsOf(page)).toHaveCount(1);
  await expect(rowsOf(page)).toContainText("Paper");
  await button(page, D.filters.clear).click();

  const sort = button(page, filled(D.rows.sortBy, { column: "Amount" }));
  await sort.click();
  await expect(rowsOf(page).first()).toContainText("Paper");
  await sort.click();
  await expect(rowsOf(page).first()).toContainText("Toner");
});

test("changes the design: a self-link, a newer table met without losing edits, and history", async () => {
  const page = await world.page(world.admin, `/data/${table}`);
  await button(page, D.tabs.design).click();
  await button(page, D.columns.add).click();
  const added = columnGroup(page, 7);
  await fillColumn(added, "parent", "Parent", "link");
  await added.getByRole("combobox", { name: D.columns.target }).selectOption(String(table));

  // somebody else, meanwhile
  const now = await read(table);
  await ok(await world.admin.api.patch(`/data-tables/${table}`, {
    headers: { "If-Match": now.etag }, data: { description: "Changed elsewhere" },
  }));
  await button(page, enCommon.save).click();
  await expect(page.getByRole("alert").filter({ hasText: D.design.conflictTitle })).toBeVisible();
  await expect(columnGroup(page, 7).getByLabel(D.columns.key, { exact: true })).toHaveValue("parent");
  await button(page, D.design.merge).click();
  await expect(page.getByRole("textbox", { name: D.design.description, exact: true })).toHaveValue("Changed elsewhere");
  await button(page, enCommon.save).click();
  await expect(page.getByText(D.design.saved)).toBeVisible();
  const saved = await read(table);
  expect(saved.description).toBe("Changed elsewhere");
  expect(saved.definition.columns.at(-1)).toMatchObject({ key: "parent", type: "link", table_id: table });

  await button(page, D.tabs.history).click();
  await expect(page.getByText(filled(D.history.version, { number: 1 }), { exact: true })).toBeVisible();
  await expect(page.getByText(filled(D.history.added, { keys: "parent" }))).toBeVisible();
});

test("warns that workflows use what is removed or deleted, and goes on only when told", async () => {
  const page = await world.page(world.admin, `/data/${table}`);
  const confirmed: string[] = [];
  await page.route((url) => url.origin === new URL(API_URL).origin && url.pathname.startsWith(`/data-tables/${table}`), async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith("/usage")) {
      return route.fulfill({ json: { count: 1, workflows: [{ id: 1, name: "Leave", columns: ["parent"] }] }, headers: CORS });
    }
    const changes = request.method() === "PATCH" || request.method() === "DELETE";
    if (changes && url.searchParams.get("confirm") !== "true") {
      return route.fulfill({ status: 409, json: { detail: "Workflows use it", error: "data_tables.used_by_workflows" }, headers: CORS });
    }
    if (changes) confirmed.push(request.method());
    return route.fallback();
  });
  await button(page, D.tabs.design).click();
  await button(page, filled(D.columns.remove, { number: 7 })).click();
  await button(page, enCommon.save).click();
  const asked = page.getByRole("alertdialog", { name: D.usage.title });
  await expect(asked).toContainText(filled(D.usage.line, { name: "Leave", columns: "parent" }));
  await button(asked, enCommon.cancel).click();
  expect(confirmed).toEqual([]);
  expect((await read(table)).definition.columns).toHaveLength(7);
  await button(page, enCommon.save).click();
  await button(page.getByRole("alertdialog", { name: D.usage.title }), D.usage.confirm).click();
  await expect(page.getByText(D.design.saved)).toBeVisible();
  expect(confirmed).toEqual(["PATCH"]);
  expect((await read(table)).definition.columns).toHaveLength(6);

  // deleting the whole table asks too; said no. The pointer is where it confirmed, which
  // is where the toasts are: one stays as long as it is pointed at
  await page.mouse.move(0, 0);
  await button(page, D.view.delete).click();
  await answerTo(page, D.delete.title, enCommon.delete).click();
  const again = page.getByRole("alertdialog", { name: D.usage.title });
  await expect(again).toContainText("Leave");
  await button(again, enCommon.cancel).click();
  await ok(await world.admin.api.get(`/data-tables/${table}`, AGAIN));
});

test("exports, refuses a file with errors row by row, then imports a good one", async ({}, testInfo) => {
  const page = await world.page(world.admin, `/data/${table}`);
  const download = page.waitForEvent("download");
  await button(page, D.view.export).click();
  expect((await download).suggestedFilename()).toBe(`data-table-${table}.xlsx`);

  const bad = testInfo.outputPath("bad.xlsx");
  const good = testInfo.outputPath("good.xlsx");
  await python(WORKBOOK, bad, JSON.stringify([["title", "amount"], ["Desk", "a lot"], [null, 5]]));
  await python(WORKBOOK, good, JSON.stringify([["title", "amount"], ["Desk", 150], ["Toner", 85]]));

  await button(page, D.view.import).click();
  await expect(page.getByRole("heading", { name: D.import.title })).toBeVisible();
  const file = page.locator('input[type="file"]');
  await file.setInputFiles(bad);
  await button(page, enImports.check).click();
  const problems = page.getByRole("row").filter({ hasText: /amount|title/ });
  await expect(problems.filter({ hasText: "2" }).first()).toBeVisible();
  await expect(problems.filter({ hasText: "3" }).first()).toBeVisible();
  const send = page.getByRole("button", { name: /^Import \d+ rows$/ });
  await expect(send).toBeDisabled();
  expect(await apiRows(table)).toHaveLength(2);

  await file.setInputFiles(good);
  // "Toner" changes its row, "Desk" is new
  await page.getByRole("combobox", { name: enImports.keyColumn }).selectOption("title");
  await button(page, enImports.check).click();
  await expect(page.getByText(enImports.ready)).toBeVisible();
  await send.click();
  await expect(page.getByText(filled(enImports.done, { created: 1, updated: 1 }))).toBeVisible();
  await expect(rowsOf(page)).toHaveCount(3);
  expect((await apiRows(table)).find((r) => r.data.title === "Toner")?.data.amount).toBe(85);
});

test("a role that may only read sees the rows, no names from a hidden table, and nothing to change", async () => {
  const page = await world.page(reader, "/data");
  await expect(button(page, D.list.new)).toHaveCount(0);
  await expect(page.getByRole("link").filter({ hasText: `Suppliers ${world.run}` })).toHaveCount(0);
  const link = page.getByRole("link").filter({ hasText: tableName() });
  await expect(link).toContainText(D.list.readOnly);
  await link.click();
  await expect(page.getByText(D.view.readOnly)).toBeVisible();
  await expect(rowsOf(page)).toHaveCount(3);
  for (const name of [D.rows.add, D.view.import, D.view.delete, D.tabs.design, D.tabs.history]) {
    await expect(button(page, name)).toHaveCount(0);
  }
  await expect(page.getByRole("button", { name: /^(Edit|Delete) row/ })).toHaveCount(0);
  await expect(button(page, D.view.export)).toBeVisible();
  const paper = rowsOf(page).filter({ hasText: "Paper" });
  await expect(paper.getByTitle(D.rows.idOnly)).toContainText(`#${acme}`);
  await expect(page.getByText("Acme Supplies")).toHaveCount(0);

  await page.goto(`/data/${suppliers}`);
  await expect(page.getByText(D.view.notFound)).toBeVisible();
  const other = await world.page(world.stranger, `/data/${table}`);
  await expect(other.getByText(D.view.notFound)).toBeVisible();
  const none = await world.page(outsider, "/data");
  await expect(none.getByText(enCommon.accessDeniedTitle)).toBeVisible();
  await expect(none.getByRole("link", { name: enNavigation.dataTables })).toHaveCount(0);
});

test("reads right to left in Arabic and fits a phone", async () => {
  const page = await world.page(world.admin, "/data", { lang: "ar", size: "phone" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { name: arData.list.title })).toBeVisible();
  await expectNoSidewaysScroll(page, "the list");
  await button(page, arData.list.new).click();
  await expect(page.getByRole("dialog", { name: arData.create.title })).toBeVisible();
  await expectNoSidewaysScroll(page, "the new table dialog");
  await button(page, arCommon.cancel).click();

  await page.goto(`/data/${table}`);
  await expect(rowsOf(page)).toHaveCount(3);
  await expectNoSidewaysScroll(page, "the rows");
  await button(page, arData.rows.add).click();
  await expect(page.getByRole("dialog", { name: arData.rows.addTitle })).toBeVisible();
  await expectNoSidewaysScroll(page, "the row dialog");
  await button(page, arCommon.cancel).click();
  await button(page, arData.tabs.design).click();
  await expect(page.getByRole("group", { name: filled(arData.columns.group, { number: 1 }), exact: true })).toBeVisible();
  await expectNoSidewaysScroll(page, "the design");
  await button(page, arData.tabs.history).click();
  await expect(page.getByText(filled(arData.history.version, { number: 1 }), { exact: true })).toBeVisible();
  await expectNoSidewaysScroll(page, "the history");
});
