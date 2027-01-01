import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { test, type Page } from "@playwright/test";

import enExam from "../messages/en/exam.json";
import { answerOn, card, expectNoSidewaysScroll, ok, type MadeForm } from "./forms-e29";
import {
  AGAIN, answerTo, documentOf, draw, dropper, expect, expectSaved, filled, lineOf, node, openStep, pick, stepOf, TEXT, World, type Person,
} from "./workflows-e37";

// E4.1 in the browser: a workflow with a wait and a form step, drawn, published
// and run to its end; the runs page, with a retry and a cancel; the page in
// Arabic on a phone, and without workflows:publish. What the API and the engine
// do on their own is in e2e/workflow-e41-curl.sh and cx-api/tests.
//
// Needs the 8f9a0b1c2d3e migration. The tests share one world and run in order.
// All in throwaway organisations (the isolation fixture, tag e41runs), removed
// at the end with their event_outbox rows.

test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);

const { canvas: C, settings: S, workflows: W, tasks: T } = TEXT.en;
const R = W.runs;
const AR = TEXT.ar.workflows.runs;
const TAG = "e41runs";

const API_DIR = path.resolve(__dirname, "../../cx-api");
const PYTHON = process.env.E2E_API_PYTHON
  ?? path.join(API_DIR, process.platform === "win32" ? "venv/Scripts/python.exe" : "venv/bin/python");

async function python(code: string, ...args: (string | number)[]): Promise<string> {
  const { stdout } = await promisify(execFile)(PYTHON, ["-c", code, ...args.map(String)], {
    cwd: API_DIR, encoding: "utf8", timeout: 180_000, env: { ...process.env, PYTHONUTF8: "1" },
  });
  return stdout.trim().split(/\r?\n/).pop() ?? "";
}

// World.runEngine takes only runs that are "running". This also takes the waits
// whose time has come, for this organisation alone; "wake" first moves the wake
// times of its waiting runs into the past.
const ENGINE = `
import sys, time
from datetime import datetime, timezone
import models
from sqlalchemy import text
from db import system_session
from modules.events import repository as events, service as relay
from modules.workflows import engine, repository
ORG, WAKE = int(sys.argv[1]), sys.argv[2] == "wake"

def ids(db, sql):
    return list(db.execute(text(sql), {"org": ORG, "now": datetime.now(timezone.utc)}).scalars())

events.pending_event_ids = lambda db, *, now, limit: ids(
    db, "SELECT id FROM event_outbox WHERE organisation_id = :org AND status = 'pending' AND available_at <= :now ORDER BY id")
if WAKE:
    with system_session() as db:
        db.execute(text("UPDATE workflow_instances SET wake_at = now() - interval '1 minute' "
                        "WHERE organisation_id = :org AND status = 'waiting' AND wake_at IS NOT NULL"), {"org": ORG})
        db.commit()
left = None
for _ in range(20):
    with system_session() as db:
        # taken by an API of an older version, without this one's handlers
        db.execute(text(
            "UPDATE event_outbox e SET status = 'pending', processed_at = NULL, attempts = 0, available_at = now() "
            "WHERE organisation_id = :org AND event_type = 'submission.submitted' AND status = 'done' AND EXISTS "
            "(SELECT 1 FROM (VALUES ('workflows.start'), ('workflows.answered')) h(name) WHERE NOT EXISTS "
            "(SELECT 1 FROM processed_events p WHERE p.event_id = e.id AND p.handler = h.name))"), {"org": ORG})
        db.commit()
        relay.relay(db)
    with system_session() as db:
        due = [one for one in repository.due_instances(db, now=datetime.now(timezone.utc), limit=100000) if one[1] == ORG]
    engine.run(due)
    with system_session() as db:
        left = len(ids(db, "SELECT id FROM event_outbox WHERE organisation_id = :org AND status = 'pending' AND available_at <= now() + interval '10 minutes'"))
        left += len(ids(db, "SELECT id FROM workflow_instances WHERE organisation_id = :org AND status = 'running'"))
    if left == 0:
        break
    time.sleep(2)
print(left)
`;

// only for organisations that are gone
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
let boss: Person; // the sender's manager: fills in the form, and approves
let sender: Person;
let orphan: Person; // has no manager
let reader: Person; // workflows:read and nothing else
let asked: MadeForm; // starts the drawn workflow
let answer: MadeForm; // the form of its form step
let stuckForm: MadeForm;
let slowForm: MadeForm;
let drawn: { id: number; name: string };
let stuck: { id: number; name: string };
let slow: { id: number; name: string };

const run = async (wake = false) =>
  expect(await python(ENGINE, world.fx.A.org_id, wake ? "wake" : "now"), "steps and events the engine left").toBe("0");

const runsOf = async (workflow: number): Promise<{ id: number; status: string; outcome: string | null }[]> =>
  (await ok(await world.admin.api.get(`/workflow-instances?workflow_id=${workflow}`, AGAIN))).items;

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const rowOf = (page: Page, workflow: string) => page.getByRole("row").filter({ hasText: workflow });
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });

/** Answers the only question of a form that is open on the page, and sends it. */
async function fillAndSend(page: Page, form: MadeForm, question: string, type: string, value: string) {
  await answerOn(page, "en", type, form.f(question), value);
  await expect(card(page, form.f(question)).locator("input, textarea").first()).toHaveValue(value);
  await button(page, enExam.submit).click();
  const sent = page.waitForResponse((r) => r.url().endsWith("/submit") && r.request().method() === "POST");
  await page.getByRole("alertdialog").getByRole("button", { name: enExam.submit, exact: true }).click();
  const response = await sent;
  expect(response.status(), await response.text()).toBe(200);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  world = await World.open(browser, TAG);
  // answering a form in the app needs forms:read, but not when a task asks for it: the manager has none
  const answering = await world.role(`Answers forms ${world.run}`, ["forms:read"]);
  const reading = await world.role(`Reads workflows ${world.run}`, ["workflows:read"]);
  boss = await world.hire("Bassem", "Boss");
  sender = await world.hire("Salma", "Sender", { manager_id: boss.id, role_id: answering });
  orphan = await world.hire("Omar", "Orphan", { role_id: answering });
  reader = await world.hire("Rana", "Reader", { role_id: reading });
  const one = (name: string, question: string, type: string) =>
    world.form({ name: `${name} ${world.run}`, fields: [{ key: "q", question, type, is_required: true, order: 0 }] });
  asked = await one("Request", "Days", "number");
  answer = await one("Details", "Verdict", "text");
  stuckForm = await one("Stuck request", "Days", "number");
  slowForm = await one("Slow request", "Days", "number");

  const startsOn = (form: MadeForm) => node("t", "trigger", "Start", { form_id: form.id });
  const end = node("z", "end", "Finish", { channels: ["in_app"] });
  stuck = await world.workflow(`Needs a manager ${world.run}`, documentOf(
    [startsOn(stuckForm), node("a", "approval", "Manager", { approvers: [{ kind: "manager" }], channels: ["in_app"] }), end],
    [["t", "next", "a"], ["a", "approved", "z"], ["a", "rejected", "z"]],
  ), true);
  slow = await world.workflow(`Waits a day ${world.run}`, documentOf(
    [startsOn(slowForm), node("w", "wait", "A day", { duration: { amount: 1, unit: "days" } }), end],
    [["t", "next", "w"], ["w", "next", "z"]],
  ), true);
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(4 * 60_000);
  if (!world) return;
  const ids = [world.fx.A.org_id, world.fx.B.org_id];
  await world.remove();
  await python(FORGET_EVENTS, ...ids);
});

test("draws a workflow with a wait and a form step, publishes it, and runs it to its end", async () => {
  test.setTimeout(8 * 60_000);
  const name = `Ask for details ${world.run}`;

  await test.step("draws it, sets both panels and publishes", async () => {
    const page = await world.page(world.admin, "/workflow");
    await button(page, W.list.new).click();
    const dialog = page.getByRole("dialog", { name: W.list.create.title });
    await dialog.getByLabel(W.list.create.name, { exact: true }).fill(name);
    await dialog.getByRole("button", { name: W.list.create.submit, exact: true }).click();
    await page.waitForURL(/\/workflow\/\d+$/);
    drawn = { id: Number(new URL(page.url()).pathname.split("/").pop()), name };
    await expect(stepOf(page, "trigger", W.nodeType.trigger)).toBeVisible();
    const drop = dropper(page);

    const trigger = await openStep(page, "trigger", W.nodeType.trigger, "");
    await trigger.getByLabel(S.name, { exact: true }).fill("Asked");
    await pick(trigger, S.trigger.form, asked.name);

    const wait = await drop("wait", "Cool off", -380, -150);
    await wait.getByRole("radio", { name: S.wait.times.duration, exact: true }).check();
    await wait.getByLabel(S.wait.amount, { exact: true }).fill("1");
    await wait.getByLabel(S.wait.unit, { exact: true }).selectOption({ label: S.deadline.units.minutes });

    const form = await drop("form", "Fill it", -380, 180);
    await pick(form, S.form.form, answer.name);
    const assignee = form.getByRole("group", { name: S.form.assignee, exact: true });
    await assignee.getByRole("button", { name: S.people.choose, exact: true }).click();
    // the sender's manager, as a new person starts
    await expect(assignee.getByLabel(S.people.who, { exact: true })).toHaveValue("manager");
    await form.getByLabel(S.task.instructions, { exact: true }).fill("Say what you found.");

    const end = await openStep(page, "end", W.nodeType.end, "");
    await end.getByLabel(S.name, { exact: true }).fill("Finish");

    const links = [
      ["trigger", "Asked", "wait", "Cool off"],
      ["wait", "Cool off", "form", "Fill it"],
      ["form", "Fill it", "end", "Finish"],
    ] as const;
    for (const [fromType, from, toType, to] of links) {
      await draw(page, stepOf(page, fromType, from), null, stepOf(page, toType, to));
      await expect(lineOf(page, from, null, to)).toHaveCount(1);
    }
    await expectSaved(page);
    await button(page, C.header.publish).click();
    await expect(page.getByText(C.publish.done)).toBeVisible();
    expect(await world.read(drawn.id)).toMatchObject({ status: "live", version: 1 });
  });

  await test.step("the sender sends", async () => {
    const page = await world.page(sender, `/exam/${asked.id}`);
    await fillAndSend(page, asked, "Days", "number", "4");
    await run();
  });

  await test.step("the runs page shows it waiting", async () => {
    const page = await world.page(world.admin, "/workflow");
    await page.getByRole("link", { name: W.list.runs, exact: true }).click();
    await page.waitForURL("**/workflow/runs");
    await expect(heading(page, R.title)).toBeVisible();
    await button(page, R.tabs.all).click();
    const row = rowOf(page, name);
    await expect(row.getByText(R.status.waiting, { exact: true })).toBeVisible();
    await expect(row).toContainText("Cool off");
    await expect(row).toContainText(asked.name);
    await run(true); // its minute is over
  });

  await test.step("the manager fills the form from the task, and lands back on it", async () => {
    const task = await world.taskOf(boss, name);
    expect(task.kind).toBe("form");
    const page = await world.page(boss, "/tasks");
    await page.getByRole("link").filter({ hasText: name }).click();
    await page.waitForURL(`**/tasks/${task.id}`);
    await expect(page.getByText("Say what you found.")).toBeVisible();
    await button(page, T.fillForm.start).click();
    await page.waitForURL(`**/exam/${answer.id}?answer=${task.id}`);
    await fillAndSend(page, answer, "Verdict", "text", "All in order");
    await page.waitForURL(`**/tasks/${task.id}`);
    await expect(page.getByText(T.formSent)).toBeVisible();
    await expect(button(page, T.fillForm.start)).toHaveCount(0);
    await expect(button(page, T.fillForm.continue)).toHaveCount(0);
    await run();
  });

  await test.step("the runs page shows it completed", async () => {
    expect(await runsOf(drawn.id)).toMatchObject([{ status: "completed" }]);
    const page = await world.page(world.admin, "/workflow/runs");
    await expect(heading(page, R.title)).toBeVisible();
    await button(page, R.tabs.all).click();
    await expect(rowOf(page, name).getByText(R.status.completed, { exact: true })).toBeVisible();
  });
});

test("retries a failed run and cancels a waiting one from the page", async () => {
  await world.respond(orphan, stuckForm, { [stuckForm.f("Days")]: "2" });
  await world.respond(sender, slowForm, { [slowForm.f("Days")]: "2" });
  await run();
  const [failed] = await runsOf(stuck.id);
  const [waiting] = await runsOf(slow.id);
  expect([failed.status, waiting.status]).toEqual(["failed", "waiting"]);

  const page = await world.page(world.admin, "/workflow/runs");
  await expect(rowOf(page, stuck.name).getByText(R.status.failed, { exact: true })).toBeVisible();
  // a run that waits for its time needs nobody
  await expect(rowOf(page, slow.name)).toHaveCount(0);

  await ok(await world.admin.api.patch(`/employees/${orphan.id}`, { data: { manager_id: boss.id } }));
  await button(page, filled(R.retry.label, { id: failed.id })).click();
  await expect(page.getByText(R.retry.done)).toBeVisible();
  await expect(rowOf(page, stuck.name)).toHaveCount(0);
  await run();
  expect(await runsOf(stuck.id)).toMatchObject([{ status: "waiting" }]);
  await world.taskOf(boss, stuck.name);

  await button(page, R.tabs.all).click();
  const row = rowOf(page, slow.name);
  const cancel = button(page, filled(R.cancel.label, { id: waiting.id }));
  await cancel.click();
  await answerTo(page, R.cancel.title, R.cancel.keep).click();
  await expect(row.getByText(R.status.waiting, { exact: true })).toBeVisible();
  expect(await runsOf(slow.id)).toMatchObject([{ status: "waiting" }]);

  await cancel.click();
  await answerTo(page, R.cancel.title, R.cancel.confirm).click();
  await expect(page.getByText(R.cancel.done)).toBeVisible();
  await expect(row.getByText(R.status.cancelled, { exact: true })).toBeVisible();
  await expect(cancel).toHaveCount(0);
  expect(await runsOf(slow.id)).toMatchObject([{ status: "cancelled" }]);
});

test("the runs page in Arabic on a phone doesn't scroll sideways", async () => {
  // a failed run, so both tabs have rows
  await ok(await world.admin.api.patch(`/employees/${orphan.id}`, { data: { manager_id: null } }));
  await world.respond(orphan, stuckForm, { [stuckForm.f("Days")]: "3" });
  await run();

  const page = await world.page(world.admin, "/workflow/runs", { lang: "ar", size: "phone" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(heading(page, AR.title)).toBeVisible();
  await expect(rowOf(page, stuck.name).getByText(AR.status.failed, { exact: true })).toBeVisible();
  await expectNoSidewaysScroll(page, "needs attention");
  await button(page, AR.tabs.all).click();
  await expect(rowOf(page, slow.name).getByText(AR.status.cancelled, { exact: true })).toBeVisible();
  await expectNoSidewaysScroll(page, "all runs");
});

test("no retry or cancel without workflows:publish", async () => {
  await world.respond(sender, slowForm, { [slowForm.f("Days")]: "1" });
  await run();
  const actions = (page: Page) =>
    page.getByRole("button", { name: new RegExp(`^(${[R.retry.label, R.cancel.label].map((t) => t.replace("{id}", "\\d+")).join("|")})$`) });

  // the control: the admin has both
  const full = await world.page(world.admin, "/workflow/runs");
  await button(full, R.tabs.all).click();
  await expect(rowOf(full, slow.name).first()).toBeVisible();
  expect(await actions(full).count()).toBeGreaterThan(1);

  const page = await world.page(reader, "/workflow/runs");
  await expect(rowOf(page, stuck.name).first()).toBeVisible();
  await expect(actions(page)).toHaveCount(0);
  await button(page, R.tabs.all).click();
  await expect(rowOf(page, slow.name).first()).toBeVisible();
  await expect(actions(page)).toHaveCount(0);
  const [failed] = (await runsOf(stuck.id)).filter((r) => r.status === "failed");
  expect((await reader.api.post(`/workflow-instances/${failed.id}/retry`)).status()).toBe(403);
  expect((await reader.api.post(`/workflow-instances/${failed.id}/cancel`)).status()).toBe(403);
});
