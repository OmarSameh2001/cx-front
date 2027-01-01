import { readFileSync } from "node:fs";
import path from "node:path";

import { test, type Page } from "@playwright/test";

import enExam from "../messages/en/exam.json";
import enNotifications from "../messages/en/notifications.json";
import { answerOn, card, complaints, expectNoSidewaysScroll, ok, type Lang, type MadeForm } from "./forms-e29";
import {
  addPerson, AGAIN, approvalDocument, draw, dropper, expect, expectSaved, filled, kpi, lineOf, linesOf, openStep, pick, stepNamed, stepOf, TEXT, widget, World, type Person,
} from "./workflows-e37";

// E3.9 (T3.9.3): Release 1's story in the browser. The leave request from the
// drawing of its workflow to the figures on its dashboard, a short leave, a low
// score that becomes a task for a manager, and the same decision in Arabic on a
// phone. What the API and the engine do on their own is in
// e2e/workflow-engine-curl.sh, e2e/workflow-tasks-curl.sh and cx-api/tests;
// what a dashboard shows for any form is in e38-dashboards-live.spec.ts (T3.9.4).
//
// The tests share one workflow, which the first one draws, so they run in
// order: when it fails the rest are skipped. All in throwaway organisations
// (the isolation fixture, tag e39release1).

test.describe.configure({ mode: "serial" });
test.setTimeout(2 * 60_000);

const { canvas: C, settings: S, workflows: W, tasks: T, logic: L } = TEXT.en;
const AR = TEXT.ar;
const TAG = "e39release1";

// The titles of the ready-made dashboard's figures are the API's own messages.
// Read, not imported: where the app is built (Vercel) there is no cx-api.
const enDashboards = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../cx-api/common/i18n/messages/en/dashboards.json"), "utf8"),
) as Record<"ready_responses" | "ready_decision_hours", string>;
const FIGURES = { responses: enDashboards.ready_responses, decisionHours: enDashboards.ready_decision_hours };
// What the requester is told at the end is the API's notification template
// (cx-api/modules/notifications/templates.py, "workflow.approved"): it has no
// message file of the front.
const toldApproved = (form: string) => `Approved: ${form}`;

const BRANCH = "More than 3 working days"; // what the builder writes on the branch: his own text

let world: World;
let hrName: string;
let boss: Person; // the employees' manager
let hr: Person;
let employee: Person; // asks for leave
let inspector: Person; // rates employees
let leave: MadeForm;
let leaveWorkflow: { id: number; name: string };

test.beforeAll(async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  world = await World.open(browser, TAG);
  hrName = `HR ${world.run}`;
  const hrRole = await world.role(hrName);
  // answering a form in the app needs forms:read
  const answering = await world.role(`Answers forms ${world.run}`, ["forms:read"]);
  boss = await world.hire("Bassem", "Boss");
  hr = await world.hire("Hana", "Hart", { role_id: hrRole });
  employee = await world.hire("Salma", "Sender", { manager_id: boss.id, role_id: answering });
  inspector = await world.hire("Ines", "Inspector", { role_id: answering });
  leave = await world.form({
    name: `Leave request ${world.run}`,
    fields: [
      { key: "start_date", question: "First day", type: "date", is_required: true, order: 0 },
      { key: "end_date", question: "Last day", type: "date", is_required: true, order: 1 },
      { key: "reason", question: "Reason", type: "long_text", order: 2 },
    ],
  });
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(3 * 60_000);
  await world?.remove();
});

// ── small hands ─────────────────────────────────────────────────────────────

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const saidSaved = (page: Page, outcome: string, lang: Lang = "en") => page.getByText(filled(TEXT[lang].tasks.savedAs, { outcome }));

/** A date this many days after a Monday three weeks away, as a date question takes it. */
function monday(weeks: number, plus = 0): string {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + 21 + weeks * 7);
  day.setUTCDate(day.getUTCDate() + ((8 - day.getUTCDay()) % 7) + plus);
  return day.toISOString().slice(0, 10);
}
// Monday to Sunday holds five working days wherever the weekend is; three days in a row hold three at most
const LONG = (week: number) => [monday(week), monday(week, 6)] as const;
const SHORT = (week: number) => [monday(week), monday(week, 2)] as const;

/** The leave form, answered on the page the way the employee does, and sent. Gives the response's id. */
async function askForLeave(who: Person, [from, to]: readonly [string, string], reason: string, lang: Lang = "en"): Promise<number> {
  const page = await world.page(who, `/exam/${leave.id}`, { lang });
  await answerOn(page, lang, "date", leave.f("First day"), from);
  await answerOn(page, lang, "date", leave.f("Last day"), to);
  await answerOn(page, lang, "long_text", leave.f("Reason"), reason);
  await expect(card(page, leave.f("Reason")).locator("textarea")).toHaveValue(reason);
  await button(page, enExam.submit).click();
  const sent = page.waitForResponse((r) => r.url().endsWith("/submit") && r.request().method() === "POST");
  await page.getByRole("alertdialog").getByRole("button", { name: enExam.submit, exact: true }).click();
  const response = await sent;
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).id;
}

/** Opens the person's task of this workflow from their inbox, as they do: by its row. */
async function openFromInbox(who: Person, workflow: string, look: { lang?: Lang; size?: "wide" | "phone" } = {}): Promise<Page> {
  const task = await world.taskOf(who, workflow);
  const page = await world.page(who, "/tasks", look);
  await page.getByRole("link").filter({ hasText: workflow }).click();
  await page.waitForURL(`**/tasks/${task.id}`);
  return page;
}

const historyOf = async (who: Person, task: number): Promise<{ task_id: number; outcome: string | null }[]> =>
  ok(await who.api.get(`/workflow-tasks/${task}/history`, AGAIN));

/** A deadline of 24 working hours, and the escalation to the head of the unit, as the panel offers them. */
async function giveDeadline(settings: ReturnType<Page["locator"]>): Promise<void> {
  const D = S.deadline;
  await settings.getByRole("checkbox", { name: D.on, exact: true }).check();
  await settings.getByLabel(D.amount, { exact: true }).fill("24");
  await settings.getByLabel(D.unit, { exact: true }).selectOption({ label: D.units.hours });
  await settings.getByRole("radio", { name: new RegExp(`^${D.clocks.business}`) }).check();
  await settings.getByLabel(D.escalation, { exact: true }).selectOption({ label: D.escalations.reassign });
}

// ── 1. the leave request ────────────────────────────────────────────────────

test("the leave request, from the drawing of its workflow to its dashboard", async () => {
  test.setTimeout(8 * 60_000);

  await test.step("the administrator draws the workflow with the mouse and publishes it", async () => {
    const page = await world.page(world.admin, "/workflow");
    const quiet = complaints(page);
    const name = `Leave ${world.run}`;
    await page.getByRole("button", { name: W.list.new }).click();
    const dialog = page.getByRole("dialog", { name: W.list.create.title });
    await dialog.getByLabel(W.list.create.name, { exact: true }).fill(name);
    await dialog.getByRole("button", { name: W.list.create.submit, exact: true }).click();
    await page.waitForURL(/\/workflow\/\d+$/);
    const id = Number(new URL(page.url()).pathname.split("/").pop());
    await expect(stepOf(page, "trigger", W.nodeType.trigger)).toBeVisible();
    const drop = dropper(page);

    const trigger = await openStep(page, "trigger", W.nodeType.trigger, "");
    await trigger.getByLabel(S.name, { exact: true }).fill("Leave asked");
    await pick(trigger, S.trigger.form, leave.name);
    await trigger.getByRole("button", { name: S.fields.addWorkingDays, exact: true }).click();
    await expect(trigger.getByLabel(S.fields.name, { exact: true })).toHaveValue("working_days");

    // the manager's approval, with its deadline and what happens when it passes
    const manager = await drop("approval", "Manager", -380, -200);
    await expect((await addPerson(manager, S.approval.approvers)).getByLabel(S.people.who, { exact: true })).toHaveValue("manager");
    await giveDeadline(manager);

    const condition = await drop("condition", "How long", -380, 0);
    await condition.getByRole("button", { name: S.branches.add, exact: true }).click();
    await condition.getByLabel(S.branches.label, { exact: true }).fill(BRANCH);
    await condition.getByRole("button", { name: L.addCondition, exact: true }).click();
    await expect(condition.getByLabel(L.source, { exact: true }).locator("option:checked"))
      .toHaveText(filled(S.source.field, { name: "working_days" }));
    await condition.getByLabel(L.operator, { exact: true }).selectOption({ label: L.op.gt });
    await condition.getByLabel(L.value, { exact: true }).fill("3");

    // HR, by role, with the same deadline
    const hrStep = await drop("approval", "HR decides", -380, 220);
    const person = await addPerson(hrStep, S.approval.approvers);
    await person.getByLabel(S.people.who, { exact: true }).selectOption({ label: S.people.kind.role });
    await pick(person, S.people.role, hrName);
    await giveDeadline(hrStep);

    const mark = await drop("action", "Mark it", 380, -200);
    await mark.getByRole("radio", { name: S.action.statuses.approved, exact: true }).check();
    const granted = await drop("end", "Granted", 380, 220);
    await granted.getByRole("radio", { name: new RegExp(`^${S.end.outcomes.approved}`) }).check();
    // the end that was there, the only one still without a name
    const refusedEnd = await openStep(page, "end", W.nodeType.end, "");
    await refusedEnd.getByLabel(S.name, { exact: true }).fill("Refused");
    await refusedEnd.getByRole("radio", { name: new RegExp(`^${S.end.outcomes.rejected}`) }).check();

    const kinds = {
      "Leave asked": "trigger", Manager: "approval", "How long": "condition", "HR decides": "approval", "Mark it": "action",
      Granted: "end", Refused: "end",
    } as const;
    type Step = keyof typeof kinds;
    const links: [Step, string | null, Step][] = [
      ["Leave asked", null, "Manager"],
      ["Manager", C.port.approved, "How long"],
      ["Manager", C.port.rejected, "Refused"],
      ["How long", BRANCH, "HR decides"],
      ["How long", C.port.otherwise, "Mark it"],
      ["HR decides", C.port.approved, "Mark it"],
      ["HR decides", C.port.rejected, "Refused"],
      ["Mark it", null, "Granted"],
    ];
    for (const [from, port, to] of links) {
      await draw(page, stepOf(page, kinds[from], from), port, stepOf(page, kinds[to], to));
      await expect(lineOf(page, from, port, to), `${from} > ${port ?? "next"} > ${to}`).toHaveCount(1);
    }

    await expectSaved(page);
    await button(page, C.header.publish).click();
    await expect(page.getByText(C.publish.done)).toBeVisible();
    await expect(page.getByText(W.status.live, { exact: true })).toBeVisible();

    const saved = await world.read(id);
    expect(saved).toMatchObject({ name, status: "live", version: 1 });
    expect(linesOf(saved.document)).toEqual([
      "HR decides > approved > Mark it",
      "HR decides > rejected > Refused",
      `How long > ${BRANCH} > HR decides`,
      "How long > default > Mark it",
      "Leave asked > next > Manager",
      "Manager > approved > How long",
      "Manager > rejected > Refused",
      "Mark it > next > Granted",
    ]);
    const deadline = {
      amount: 24, unit: "hours", clock: "business",
      escalation: { kind: "reassign", to: { kind: "unit_head", of: "requester", unit_id: null } },
    };
    expect(stepNamed(saved.document, "Manager").config).toMatchObject({ approvers: [{ kind: "manager" }], deadline });
    expect(stepNamed(saved.document, "HR decides").config).toMatchObject({ approvers: [{ kind: "role" }], deadline });
    expect(stepNamed(saved.document, "How long").config.branches[0].when)
      .toEqual({ and: [{ and: [{ ">": [{ var: "fields.working_days" }, 3] }] }] });
    expect(quiet).toEqual([]);
    leaveWorkflow = { id, name };
  });

  let submission = 0;
  await test.step("the employee asks for a long leave on the form's page", async () => {
    submission = await askForLeave(employee, LONG(0), `Family trip ${world.run}`);
    await world.runEngine();
  });

  await test.step("the manager finds the task in the inbox and approves it there", async () => {
    const page = await openFromInbox(boss, leaveWorkflow.name);
    // the task came with its deadline
    expect((await world.taskOf(boss, leaveWorkflow.name)).due_at).not.toBeNull();
    await expect(page.getByText(`Family trip ${world.run}`)).toBeVisible();
    await button(page, T.approve).click();
    await expect(saidSaved(page, T.outcome.approved)).toBeVisible();
    await world.runEngine();
  });

  await test.step("it is more than 3 working days, so HR is asked too, and approves", async () => {
    const task = await world.taskOf(hr, leaveWorkflow.name);
    expect(task.submission_id).toBe(submission);
    const page = await openFromInbox(hr, leaveWorkflow.name);
    await expect(button(page, T.approve)).toBeVisible();
    // the role's task is anyone's until taken
    if (await button(page, T.claim).count()) {
      await button(page, T.claim).click();
      await expect(page.getByText(T.claimed)).toBeVisible();
    }
    await button(page, T.approve).click();
    await expect(saidSaved(page, T.outcome.approved)).toBeVisible();
    await world.runEngine();
  });

  await test.step("the employee has the outcome among their notifications", async () => {
    const page = await world.page(employee, "/");
    await page.getByTestId("notification-bell").click();
    const bell = page.getByRole("dialog", { name: enNotifications.title });
    await expect(bell.getByRole("button").filter({ hasText: toldApproved(leave.name) })).toBeVisible();
  });

  await test.step("the ready-made dashboard counts the request and gives the time to a decision", async () => {
    const page = await world.page(world.admin, `/visualisation/form/${leave.id}`);
    await expect(kpi(page, FIGURES.responses)).toHaveText("1");
    // a few seconds from sending to deciding: a number of hours, not "no data"
    await expect(widget(page, FIGURES.decisionHours)).toBeVisible();
    await expect(kpi(page, FIGURES.decisionHours)).toHaveText(/^\d+([.,]\d+)?$/);
  });
});

// ── 2. a short leave ────────────────────────────────────────────────────────

test("a short leave goes to the manager only", async () => {
  const submission = await askForLeave(employee, SHORT(1), `Dentist ${world.run}`);
  await world.runEngine();

  const page = await openFromInbox(boss, leaveWorkflow.name);
  const task = Number(new URL(page.url()).pathname.split("/").pop());
  await button(page, T.approve).click();
  await expect(saidSaved(page, T.outcome.approved)).toBeVisible();
  await world.runEngine();

  // it was decided with no condition branch: nothing was asked of HR, and it ended
  const open = await ok(await hr.api.get("/workflow-tasks?limit=200", AGAIN));
  expect(open.items.filter((t: { submission_id: number }) => t.submission_id === submission)).toEqual([]);
  expect((await historyOf(boss, task)).filter((h) => h.outcome !== null).map((h) => [h.task_id, h.outcome])).toEqual([[task, "approved"]]);

  const bell = await world.page(employee, "/notifications");
  await expect(bell.getByText(toldApproved(leave.name))).toHaveCount(2);
  await expectNoSidewaysScroll(bell, "the notifications");

  // the dashboard counts both
  const dashboard = await world.page(world.admin, `/visualisation/form/${leave.id}`);
  await expect(kpi(dashboard, FIGURES.responses)).toHaveText("2");
});

// ── 3. a low score becomes a task ───────────────────────────────────────────

test("a low score gives the rated employee's manager one task, which they mark as done", async () => {
  test.setTimeout(5 * 60_000);
  const rated = [await world.hire("Rami", "Rated", { manager_id: boss.id }), await world.hire("Rana", "Rated", { manager_id: boss.id })];
  const question = `Was the visit as it should be? ${world.run}`;
  const form = await world.form({
    name: `Visit check ${world.run}`,
    scoring: { enabled: true },
    settings: { subject: { employee: "optional", unit: "off" } },
    fields: [{ key: "good", question, type: "boolean", right_answer: "true", score_weight: 1, order: 0 }],
  });
  const name = `Corrective ${world.run}`;

  await test.step("the administrator draws it: graded, score below 60, a task for the manager of who it is about", async () => {
    const page = await world.page(world.admin, "/workflow");
    const quiet = complaints(page);
    await page.getByRole("button", { name: W.list.new }).click();
    const dialog = page.getByRole("dialog", { name: W.list.create.title });
    await dialog.getByLabel(W.list.create.name, { exact: true }).fill(name);
    await dialog.getByRole("button", { name: W.list.create.submit, exact: true }).click();
    await page.waitForURL(/\/workflow\/\d+$/);
    const id = Number(new URL(page.url()).pathname.split("/").pop());
    await expect(stepOf(page, "trigger", W.nodeType.trigger)).toBeVisible();

    const trigger = await openStep(page, "trigger", W.nodeType.trigger, "");
    await pick(trigger, S.trigger.form, form.name);
    await trigger.getByRole("checkbox", { name: S.trigger.submitted, exact: true }).uncheck();
    await trigger.getByRole("checkbox", { name: S.trigger.graded, exact: true }).check();
    await trigger.getByRole("button", { name: L.addCondition, exact: true }).click();
    await trigger.getByLabel(L.source, { exact: true }).selectOption({ label: S.source.score });
    await trigger.getByLabel(L.operator, { exact: true }).selectOption({ label: L.op.lt });
    await trigger.getByLabel(L.value, { exact: true }).fill("60");
    // and it is about somebody
    await trigger.getByRole("button", { name: L.addCondition, exact: true }).click();
    await trigger.getByLabel(L.source, { exact: true }).nth(1).selectOption({ label: S.source.subjectEmployee });
    await trigger.getByLabel(L.operator, { exact: true }).nth(1).selectOption({ label: L.opValue.answered });

    const task = await dropper(page)("task", "Fix it", -380, 0);
    const person = await addPerson(task, S.task.assignees);
    await expect(person.getByLabel(S.people.who, { exact: true })).toHaveValue("manager");
    await person.getByLabel(S.people.managerOf, { exact: true }).selectOption({ label: S.people.of.subject });
    await task.getByLabel(S.task.instructions, { exact: true }).fill("Talk it through with them.");
    await task.getByRole("checkbox", { name: S.deadline.on, exact: true }).check();
    await task.getByLabel(S.deadline.amount, { exact: true }).fill("2");
    await task.getByLabel(S.deadline.unit, { exact: true }).selectOption({ label: S.deadline.units.days });

    await draw(page, stepOf(page, "trigger", W.nodeType.trigger), null, stepOf(page, "task", "Fix it"));
    await expect(lineOf(page, W.nodeType.trigger, null, "Fix it")).toHaveCount(1);
    await draw(page, stepOf(page, "task", "Fix it"), null, stepOf(page, "end", W.nodeType.end));
    await expect(lineOf(page, "Fix it", null, W.nodeType.end)).toHaveCount(1);

    await expectSaved(page);
    await button(page, C.header.publish).click();
    await expect(page.getByText(C.publish.done)).toBeVisible();
    const saved = await world.read(id);
    expect(saved.status).toBe("live");
    expect(saved.document.nodes.find((n: { type: string }) => n.type === "trigger").config).toMatchObject({
      events: ["submission.graded"], form_id: form.id, filter: { and: [{ and: [{ "<": [{ var: "submission.score" }, 60] }, { not: { empty: { var: "subject.id" } } }] }] },
    });
    expect(stepNamed(saved.document, "Fix it").config).toMatchObject({
      assignees: [{ kind: "manager", of: "subject" }], deadline: { amount: 2, unit: "days" },
    });
    expect(quiet).toEqual([]);
  });

  // each answered by the inspector about one of two employees: right, or wrong
  const answered: number[] = [];
  // (the third is about nobody, and wrong too)
  for (const [i, good] of [[0, false], [1, true], [-1, false]] as const) {
    const started = await ok(await inspector.api.post("/submissions/start", {
      data: i < 0 ? { form_id: form.id } : { form_id: form.id, subject_employee_id: rated[i].id },
    }), 201);
    await ok(await inspector.api.post(`/submissions/${started.id}/submit`, { data: { answers: { [form.f(question)]: good } } }));
    answered.push(started.id);
  }
  await world.runEngine();

  await test.step("the manager has one task, about the low score, with a deadline; the high one gave none", async () => {
    const mine = await ok(await boss.api.get("/workflow-tasks?limit=200", AGAIN));
    const ofThis = mine.items.filter((t: { workflow_name: string }) => t.workflow_name === name);
    expect(ofThis.map((t: { submission_id: number }) => t.submission_id)).toEqual([answered[0]]); // not the high score, nor the low one about nobody
    expect(ofThis[0].due_at).not.toBeNull();
    expect(mine.items.filter((t: { submission_id: number }) => answered.slice(1).includes(t.submission_id))).toEqual([]);
  });

  await test.step("the manager marks it as done in the inbox", async () => {
    const task = await world.taskOf(boss, name);
    const page = await openFromInbox(boss, name);
    await expect(page.getByText("Talk it through with them.")).toBeVisible();
    await button(page, T.markDone).click();
    await expect(saidSaved(page, T.outcome.done)).toBeVisible();
    expect((await historyOf(boss, task.id)).find((h) => h.task_id === task.id)).toMatchObject({ outcome: "done" });
    await world.runEngine();
    const left = await ok(await boss.api.get("/workflow-tasks?limit=200", AGAIN));
    expect(left.items.filter((t: { workflow_name: string }) => t.workflow_name === name)).toEqual([]);
  });
});

// ── 4. the same decision, in Arabic, on a phone ─────────────────────────────

test("in Arabic on a phone, the manager approves a leave on a page that reads right to left", async () => {
  const form = await world.form({
    name: `Leave ar ${world.run}`,
    fields: [{ key: "days", question: "How many days?", type: "number", is_required: true, order: 0 }],
  });
  const name = `Leave decision ${world.run}`;
  await world.workflow(name, approvalDocument(form, { approvers: [{ kind: "manager" }] }), true);
  await world.respond(employee, form, { [form.f("How many days?")]: 5 });
  await world.runEngine();

  const task = await world.taskOf(boss, name);
  const page = await world.page(boss, "/tasks", { lang: "ar", size: "phone" });
  const quiet = complaints(page);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { name: AR.tasks.title, exact: true })).toBeVisible();
  await expectNoSidewaysScroll(page, "the Arabic inbox on a phone");
  await page.getByRole("link").filter({ hasText: name }).click();
  await page.waitForURL(`**/tasks/${task.id}`);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

  const approve = button(page, AR.tasks.approve);
  await expect(approve).toBeInViewport({ ratio: 1 });
  await expect(button(page, AR.tasks.reject)).toBeInViewport({ ratio: 1 });
  await expectNoSidewaysScroll(page, "the Arabic task on a phone");
  await approve.click();
  await expect(saidSaved(page, AR.tasks.outcome.approved, "ar")).toBeVisible();
  await expect(approve).toHaveCount(0);
  expect((await historyOf(boss, task.id)).find((h) => h.task_id === task.id)).toMatchObject({ outcome: "approved" });
  expect(quiet).toEqual([]);
});
