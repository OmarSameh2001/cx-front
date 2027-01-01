import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { test, type Page } from "@playwright/test";

import enAudit from "../messages/en/audit.json";
import { expectNoSidewaysScroll, ok, type MadeForm } from "./forms-e29";
import {
  approvalDocument, documentOf, expect, filled, lineOf, node, stepOf, TEXT, World, type Person,
} from "./workflows-e37";

// E4.4 in the browser: simulating a draft on the canvas, the path of a run, the
// audit log's workflow filter and export, connecting two steps by keyboard, the
// inbox in Arabic at 375px, and a workflow started from the expense template.
// All in throwaway organisations (tag e44sim), removed at the end.

test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);

const { canvas: C, workflows: W, tasks: T } = TEXT.en;
const R = W.runs;

// only the events of organisations that are gone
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
const API_DIR = path.resolve(__dirname, "../../cx-api");
const PYTHON = process.env.E2E_API_PYTHON
  ?? path.join(API_DIR, process.platform === "win32" ? "venv/Scripts/python.exe" : "venv/bin/python");

let world: World;
let boss: Person;
let sender: Person;
let form: MadeForm;
let live: { id: number; name: string };

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

const approval = () => approvalDocument(form, { approvers: [{ kind: "manager" }] });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  world = await World.open(browser, "e44sim");
  const answering = await world.role(`Answers forms ${world.run}`, ["forms:read"]);
  boss = await world.hire("Bassem", "Boss");
  sender = await world.hire("Salma", "Sender", { manager_id: boss.id, role_id: answering });
  form = await world.form({
    name: `Leave ${world.run}`, fields: [{ key: "days", question: "Days", type: "number", is_required: true, order: 0 }],
  });
  live = await world.workflow(`Approve leave ${world.run}`, approval(), true);
  await world.respond(sender, form, { [form.f("Days")]: "5" });
  await world.runEngine();
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(4 * 60_000);
  if (!world) return;
  const ids = [world.fx.A.org_id, world.fx.B.org_id].map(String);
  await world.remove();
  await promisify(execFile)(PYTHON, ["-c", FORGET_EVENTS, ...ids], { cwd: API_DIR, timeout: 180_000 });
});

test("simulates a draft on the canvas, and marks the result as outdated after an edit", async () => {
  // not published, and for no trigger of a real response
  const draft = await world.workflow(`Draft ${world.run}`, approval());
  const page = await world.page(world.admin, `/workflow/${draft.id}`);
  await button(page, C.header.simulate).click();
  const panel = page.getByRole("region", { name: C.sim.title, exact: true });
  await panel.getByRole("spinbutton").first().fill("5");
  await button(page, `${C.sim.requester}: ${C.sim.anyPerson}`).click();
  await button(page, sender.name).click();
  await button(page, C.sim.run).click();

  await expect(panel.getByRole("listitem").filter({ hasText: "Approve the request" })).toContainText(boss.name);
  await expect(panel.getByText(filled(C.sim.ends, { outcome: C.sim.outcome.approved }))).toBeVisible();
  // on the canvas too, in words
  await expect(stepOf(page, "approval", "Approve the request")).toContainText(/Step \d/);
  await expect(stepOf(page, "end", "Refused")).toHaveAccessibleName(new RegExp(C.path.offPath));

  const step = stepOf(page, "end", "Refused");
  await step.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await button(page, C.header.simulate).click();
  await expect(panel.getByText(C.sim.outdated)).toBeVisible();
  // nothing was run by it
  const runs = await ok(await world.admin.api.get(`/workflow-instances?workflow_id=${draft.id}`));
  expect(runs.total).toBe(0);
});

test("shows the path of a run, from the runs page", async () => {
  const [run] = (await ok(await world.admin.api.get(`/workflow-instances?workflow_id=${live.id}`))).items;
  const page = await world.page(world.admin, "/workflow/runs");
  await button(page, R.tabs.all).click();
  await page.getByRole("link", { name: filled(R.path.label, { id: run.id }), exact: true }).click();
  await page.waitForURL(`**/workflow/runs/${run.id}`);
  await expect(page.getByRole("heading", { name: filled(R.path.title, { id: run.id }) })).toBeVisible();
  await expect(stepOf(page, "approval", "Approve the request")).toContainText(C.path.waiting);
  await expect(page.getByRole("region", { name: R.path.steps })).toContainText("Approve the request");
  await expect(button(page, filled(R.cancel.label, { id: run.id }))).toBeVisible();
});

test("filters the audit log by workflow and exports it", async () => {
  const page = await world.page(world.admin, "/audit");
  await button(page, `${enAudit.workflow}: ${enAudit.any}`).click();
  const listed = page.waitForResponse((r) => r.url().includes("/audit/events") && r.url().includes(`workflow_id=${live.id}`));
  await button(page, live.name).click();
  expect((await listed).status()).toBe(200);
  await expect(page.getByText(filled(enAudit.workflowChip, { name: live.name }))).toBeVisible();

  const asked = page.waitForRequest((r) => r.url().includes("/audit/export"));
  const saved = page.waitForEvent("download");
  await button(page, enAudit.export.button).click();
  expect((await asked).url()).toContain(`workflow_id=${live.id}`);
  expect((await saved).suggestedFilename()).toBe("audit-log.csv");
});

test("connects two steps by keyboard alone", async () => {
  const draft = await world.workflow(`Keys ${world.run}`, documentOf(
    [node("t", "trigger", "Start", { form_id: form.id }), node("z", "end", "Finish")], [],
  ));
  const page = await world.page(world.admin, `/workflow/${draft.id}`);
  await stepOf(page, "trigger", "Start").focus();
  // selects it, then goes to its settings
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: C.connections.title })).toBeVisible();
  await page.keyboard.press("Enter");
  const way = page.getByLabel(C.connections.next, { exact: true });
  for (let i = 0; i < 60 && !(await way.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(way).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(lineOf(page, "Start", null, "Finish")).toHaveCount(1);
});

test("the inbox in Arabic at 375px doesn't scroll sideways", async () => {
  const task = await world.taskOf(boss, live.name);
  const page = await world.page(boss, "/tasks", { lang: "ar", size: "phone" });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("link").filter({ hasText: live.name })).toBeVisible();
  await expectNoSidewaysScroll(page, "inbox");
  await page.getByRole("link").filter({ hasText: live.name }).click();
  await page.waitForURL(`**/tasks/${task.id}`);
  await expect(page.getByRole("group", { name: filled(TEXT.ar.tasks.decisionFor, { title: task.title }) })
    .getByRole("button", { name: TEXT.ar.tasks.approve, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: T.approve, exact: true })).toHaveCount(0);
  await expectNoSidewaysScroll(page, "task");
});

test("starts a workflow from the expense template", async () => {
  await world.role(`Finance ${world.run}`);
  const templates: { key: string; name: string; choose: { kind: "form" | "role" | "unit" }[] }[] =
    await ok(await world.admin.api.get("/workflows/templates"));
  expect(templates.map((t) => t.key)).toEqual(expect.arrayContaining(["complaint", "expense", "hiring", "onboarding"]));
  const expense = templates.find((t) => t.key === "expense")!;

  const page = await world.page(world.admin, "/workflow");
  await button(page, W.list.templates.open).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button").filter({ hasText: expense.name }).click();
  for (const [i, choice] of expense.choose.entries()) {
    await dialog.locator(`#template-${i}`).click();
    const options = dialog.locator("ul button");
    await (choice.kind === "form" ? options.filter({ hasText: form.name }) : options.first()).click();
  }
  await button(page, W.list.templates.submit).click();
  await page.waitForURL(/\/workflow\/\d+$/);
  await expect(page.getByRole("application", { name: C.aria.canvas })).toBeVisible();
});
