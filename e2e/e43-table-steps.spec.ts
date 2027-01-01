import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { test, type Locator, type Page } from "@playwright/test";

import { expectNoSidewaysScroll, ok, type MadeForm } from "./forms-e29";
import {
  AGAIN, documentOf, expect, expectSaved, filled, node, openStep, pick, settingsOf, stepOf, TEXT, World,
} from "./workflows-e37";

// E4.3 on the canvas: table steps bound to tables, a condition on a linked
// row's column, a sub-workflow with mapped inputs, an issue on a required
// column, a run through the real engine, then Arabic on a phone. The API and
// the engine on their own are in e2e/workflow-tables-curl.sh and cx-api/tests.
//
// All in throwaway organisations (the isolation fixture, tag e43steps), removed
// at the end. The tests share one workflow: they run in order.

test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);

const { canvas: C, settings: S, workflows: W, logic: L } = TEXT.en;
const AR = TEXT.ar;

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

let world: World;
let asked: MadeForm;
const tables = { suppliers: 0, catalogue: 0, orders: 0, stock: 0 };
let flow: number;
let child: { id: number; name: string };
const name = (what: string) => `${what} ${world.run}`;

const column = (key: string, label: string, type: string, more: object = {}) =>
  ({ key, label, type, required: false, ...more });

async function makeTable(title: string, columns: object[]): Promise<number> {
  return (await ok(await world.admin.api.post("/data-tables", {
    data: { name: name(title), definition: { schema: "table/1.0", columns, access: { read: [], write: [] } } },
  }), 201)).id;
}

const addRow = async (table: number, data: object): Promise<number> =>
  (await ok(await world.admin.api.post(`/data-tables/${table}/rows`, { data: { data } }), 201)).id;
const rowsOf = async (table: number): Promise<Record<string, unknown>[]> =>
  (await ok(await world.admin.api.get(`/data-tables/${table}/rows?limit=100`, AGAIN))).items
    .map((r: { data: Record<string, unknown> }) => r.data);
const runOf = async (id: string) =>
  (await world.read(flow)).document.nodes.find((n: { id: string }) => n.id === id).config;

const select = (settings: Locator, label: string) => settings.getByLabel(label, { exact: true });
const button = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true });
const chooseAction = (settings: Locator, action: keyof typeof S.action.actions) =>
  select(settings, S.action.action).selectOption({ label: S.action.actions[action] });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  world = await World.open(browser, "e43steps");
  tables.suppliers = await makeTable("Suppliers", [column("name", "Name", "text"), column("city", "City", "text")]);
  const supplier = column("supplier", "Supplier", "link", { table_id: tables.suppliers });
  tables.catalogue = await makeTable("Catalogue", [column("item", "Item", "text"), supplier]);
  tables.orders = await makeTable("Orders", [
    column("item", "Item", "text", { required: true }), column("qty", "Quantity", "number"), supplier,
  ]);
  tables.stock = await makeTable("Stock", [
    column("item", "Item", "text", { required: true }), column("total", "Total", "number"),
  ]);
  const acme = await addRow(tables.suppliers, { name: "Acme Supplies", city: "Cairo" });
  await addRow(tables.catalogue, { item: "Paper", supplier: acme });

  asked = await world.form({
    name: name("Order"),
    fields: [
      { key: "item", question: "Item wanted", type: "text", is_required: true, order: 0 },
      { key: "qty", question: "How many", type: "number", is_required: true, order: 1 },
    ],
  });
  const end = node("z", "end", "Finish", { channels: ["in_app"] });
  // started by no event: only another workflow runs it, and gives it "city"
  child = await world.workflow(name("Record the city"), documentOf(
    [
      node("t", "trigger", "Start", { events: [] }),
      node("c", "condition", "Which city", {
        branches: [{ id: "cairo", label: "Cairo", when: { and: [{ and: [{ "==": [{ var: "fields.city" }, "Cairo"] }] }] } }],
      }),
      end,
    ],
    [["t", "next", "c"], ["c", "cairo", "z"], ["c", "default", "z"]],
  ), true);
  flow = (await world.workflow(name("Order supplies"), documentOf(
    [
      node("t", "trigger", "Start", { form_id: asked.id }),
      node("find", "action", "Look up"),
      node("cond", "condition", "Where from", { branches: [{ id: "cairo", label: "From Cairo", when: null }] }),
      node("log", "action", "Log it"),
      node("stock", "action", "Count it"),
      node("sub", "sub_workflow", "Record"),
      end,
    ],
    [
      ["t", "next", "find"], ["find", "next", "cond"], ["cond", "cairo", "log"], ["cond", "default", "z"],
      ["log", "next", "stock"], ["stock", "next", "sub"], ["sub", "next", "z"],
    ],
  ))).id;
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(5 * 60_000);
  if (!world) return;
  const ids = [world.fx.A.org_id, world.fx.B.org_id].map(String);
  await world.remove();
  await promisify(execFile)(PYTHON, ["-c", FORGET_EVENTS, ...ids], {
    cwd: API_DIR, encoding: "utf8", timeout: 120_000, env: { ...process.env, PYTHONUTF8: "1" },
  });
});

test("binds find, insert, upsert and sub-workflow steps, is told of a required column, and publishes", async () => {
  test.setTimeout(8 * 60_000);
  const page = await world.page(world.admin, `/workflow/${flow}`);
  await expect(button(page, filled(C.palette.add, { type: W.nodeType.sub_workflow }))).toBeVisible();

  await test.step("find a catalogue row by an answer", async () => {
    const settings = await openStep(page, "action", "Look up");
    await chooseAction(settings, "find_row");
    await pick(settings, S.table.table, name("Catalogue"));
    await select(settings, S.table.matchColumn).selectOption("item");
    await select(settings, S.table.matchValue).selectOption("var:q.item");
    await expect(stepOf(page, "action", "Look up")).toContainText(filled(C.summary.table.find_row, { table: name("Catalogue") }));
  });

  await test.step("a condition on the linked supplier's city", async () => {
    const settings = await openStep(page, "condition", "Where from");
    await settings.getByRole("button", { name: L.addCondition, exact: true }).click();
    await select(settings, L.source).selectOption("p:rows.find.supplier.city");
    await select(settings, L.operator).selectOption("eq");
    await select(settings, L.value).fill("Cairo");
  });

  await test.step("add an order row, its required column left out", async () => {
    const settings = await openStep(page, "action", "Log it");
    await chooseAction(settings, "insert_row");
    await pick(settings, S.table.table, name("Orders"));
    await select(settings, "Quantity").selectOption("var:q.qty");
    // a link takes the link of a row found earlier
    await select(settings, "Supplier").selectOption("var:rows.find.supplier");
  });

  await test.step("change the stock row, or add it", async () => {
    const settings = await openStep(page, "action", "Count it");
    await chooseAction(settings, "upsert_row");
    await pick(settings, S.table.table, name("Stock"));
    // a row's own id can't be what a new row is found by
    await expect(select(settings, S.table.matchColumn).locator('option[value="id"]')).toHaveCount(0);
    await select(settings, S.table.matchColumn).selectOption("item");
    await select(settings, S.table.matchValue).selectOption("var:q.item");
    await select(settings, "Total").selectOption("var:q.qty");
    // what it is found by fills it, so it isn't asked for again
    await expect(select(settings, "Item")).toBeVisible();
  });

  await test.step("the other workflow and what it is given", async () => {
    const settings = await openStep(page, "sub_workflow", "Record");
    await pick(settings, S.subWorkflow.workflow, child.name);
    await select(settings, "city").selectOption("var:rows.find.supplier.city");
  });

  await test.step("the required column says so, on its own field", async () => {
    await expectSaved(page);
    const { issues } = await ok(await world.admin.api.post(`/workflows/${flow}/check`));
    expect(issues.map((i: { code: string; field: string }) => [i.code, i.field]))
      .toEqual([["workflow_checks.column_required", "config.run.values.item"]]);
    await page.mouse.move(0, 500);
    await button(page, C.header.check).click();
    // picking it opens the step and brings it into view
    await page.getByRole("button", { name: issues[0].message }).click();
    const settings = await settingsOf(page, "action", "Log it");
    await expect(settings.locator('[data-setting="config.run.values.item"]')).toContainText(issues[0].message);
    const item = select(settings, filled(S.table.required, { name: "Item" }));
    await item.selectOption("var:q.item");
    await expectSaved(page);
  });

  await test.step("publishes what was chosen", async () => {
    await page.mouse.move(0, 500);
    await button(page, C.header.publish).click();
    await expect(page.getByText(C.publish.done)).toBeVisible();
    expect(await world.read(flow)).toMatchObject({ status: "live", version: 1 });
    expect((await runOf("log")).run).toEqual({
      action: "table.insert_row", table_id: tables.orders,
      values: { qty: { var: "q.qty" }, supplier: { var: "rows.find.supplier" }, item: { var: "q.item" } },
    });
    expect((await runOf("stock")).run).toEqual({
      action: "table.upsert_row", table_id: tables.stock,
      match: { column: "item", value: { var: "q.item" } }, values: { total: { var: "q.qty" } },
    });
    expect((await runOf("sub")).inputs).toEqual({ city: { var: "rows.find.supplier.city" } });
  });
});

test("a run through the engine writes the rows", async () => {
  await world.respond(world.admin, asked, { [asked.f("Item wanted")]: "Paper", [asked.f("How many")]: 3 });
  await world.runEngine();
  await expect.poll(async () => (await rowsOf(tables.orders)).length).toBe(1);
  expect((await rowsOf(tables.orders))[0]).toMatchObject({ item: "Paper", qty: 3 });
  expect((await rowsOf(tables.orders))[0].supplier).toEqual(expect.any(Number));
  expect(await rowsOf(tables.stock)).toEqual([{ item: "Paper", total: 3 }]);
  const runs = (await ok(await world.admin.api.get(`/workflow-instances?workflow_id=${flow}`, AGAIN))).items;
  expect(runs).toMatchObject([{ status: "completed" }]);
});

test("the steps' settings in Arabic on a phone", async () => {
  const page = await world.page(world.admin, `/workflow/${flow}`, { lang: "ar", size: "phone" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await stepOf(page, "action", "Log it", "ar").click();
  await button(page, filled(AR.canvas.panel.settingsOf, { name: "Log it" })).click();
  const panel = page.getByRole("complementary", { name: AR.canvas.panel.settings, exact: true });
  await expect(panel.getByLabel(AR.settings.action.action, { exact: true })).toHaveValue("table.insert_row");
  await expect(panel.getByLabel(filled(AR.settings.table.required, { name: "Item" }), { exact: true })).toHaveValue("var:q.item");
  // a fixed value, by the keyboard: its input takes the column's type
  const quantity = panel.getByLabel("Quantity", { exact: true });
  await quantity.focus();
  await quantity.selectOption("fixed");
  await panel.getByLabel(filled(AR.settings.value.fixedFor, { name: "Quantity" }), { exact: true }).fill("5");
  await expect(quantity).toHaveValue("fixed");
  await expectNoSidewaysScroll(page, "a table step's settings");
});
