import { expect as baseExpect, test, type APIRequestContext, type Page, type Route } from "@playwright/test";

import type { BusinessCalendar, BusinessCalendarRead } from "../dto/calendar/calendar";
import type { WorkflowTemplate } from "../dto/workflow/workflow";
import arSubmissions from "../messages/ar/submissions.json";
import enBuilder from "../messages/en/builder.json";
import enCommon from "../messages/en/common.json";
import enEmployees from "../messages/en/employees.json";
import enOrganisation from "../messages/en/organisation.json";
import enSubmissions from "../messages/en/submissions.json";
import enTable from "../messages/en/table.json";
import enTasks from "../messages/en/tasks.json";
import enCanvas from "../messages/en/workflowCanvas.json";
import enWorkflows from "../messages/en/workflows.json";
import { daysBetween, mergeCalendars } from "../utils/calendar/calendar";
import { fillTemplate } from "../utils/workflow/template";
import { expectNoSidewaysScroll, FormShelf, signedInAs, speak } from "./forms-e29";
import { API_URL, USERS } from "./users";

// The screens of the M3 check's findings: the business calendar (E1), the
// workflow templates (E2), what a sender is told (B2), a response a workflow
// decides (B4), the "form" step (B6), an employee's open tasks (E5), what
// publishing a form breaks (E6) and the Teams channel (E10).
//
// What the API answers on these is made up here, so the seeded organisation
// keeps its calendar and its people, and each case can be shown. Only E6 makes
// a form (removed at the end). The API's own side is in the curl scripts.

/* eslint-disable @typescript-eslint/no-explicit-any */

const expect = baseExpect.configure({ timeout: 15_000 });
test.use({ storageState: USERS.orgAdmin.storage });

/** Answers one path of the API (its query left out), by method; the rest goes on to the real one. */
async function mock(page: Page, path: string, replies: Record<string, (route: Route) => unknown>) {
  await page.route((url) => url.origin === new URL(API_URL).origin && url.pathname === path, async (route) => {
    const reply = replies[route.request().method()];
    if (!reply) return route.fallback();
    const found = reply(route);
    await route.fulfill(found && typeof found === "object" && "status" in found && "json" in found ? (found as object) : { json: found });
  });
}

const answer = (page: Page, title: string, button: string) =>
  page.getByRole("alertdialog", { name: title }).getByRole("button", { name: button, exact: true });

// ── E1: the business calendar ───────────────────────────────────────────────

const C = enOrganisation.calendar;
const DEFAULTS: BusinessCalendarRead = {
  timezone: "Africa/Cairo", weekend_days: [5, 6], work_start: "09:00", work_end: "17:00", holidays: [], is_default: true,
  unit_id: null, inherited: false,
};

test.describe("working days and holidays", () => {
  async function open(page: Page, stored: BusinessCalendarRead) {
    const now = { stored, saved: [] as BusinessCalendar[], refuse: null as object | null };
    await mock(page, "/business-calendar", {
      GET: () => now.stored,
      PUT: (route) => {
        if (now.refuse) return now.refuse;
        const sent = route.request().postDataJSON() as BusinessCalendar;
        now.saved.push(sent);
        now.stored = { ...sent, is_default: false, unit_id: null, inherited: false };
        return now.stored;
      },
    });
    await page.goto("/organisation");
    const panel = page.getByRole("region", { name: C.title, exact: true });
    await expect(panel.getByLabel(C.from, { exact: true })).toHaveValue(stored.work_start);
    return { now, panel, save: panel.getByRole("button", { name: enCommon.save, exact: true }) };
  }

  test("the defaults say so; a range of holidays, the weekend and the timezone are saved whole", async ({ page }) => {
    const { now, panel, save } = await open(page, DEFAULTS);
    await expect(panel.getByText(C.isDefault)).toBeVisible();
    await expect(panel.getByText(C.hint)).toBeVisible();

    await panel.getByLabel(C.timezone, { exact: true }).click();
    await panel.getByRole("searchbox").fill("riyadh");
    await panel.getByRole("button", { name: "Asia/Riyadh", exact: true }).click();
    await panel.getByLabel(C.firstDay, { exact: true }).fill("2099-03-29");
    await panel.getByLabel(C.lastDay, { exact: true }).fill("2099-03-31");
    await panel.getByLabel(C.holidayName, { exact: true }).fill("Eid");
    await panel.getByRole("button", { name: C.addHoliday, exact: true }).click();
    await expect(panel.getByRole("listitem")).toHaveCount(3);
    await expect(panel.getByText(C.unsaved, { exact: true })).toBeVisible();
    // the same day again
    await panel.getByLabel(C.firstDay, { exact: true }).fill("2099-03-30");
    await panel.getByRole("button", { name: C.addHoliday, exact: true }).click();
    await expect(panel.getByText(C.already)).toBeVisible();

    await save.click();
    await expect(page.getByText(C.saved)).toBeVisible();
    expect(now.saved).toEqual([{
      timezone: "Asia/Riyadh", weekend_days: [5, 6], work_start: "09:00", work_end: "17:00",
      holidays: ["2099-03-29", "2099-03-30", "2099-03-31"].map((date) => ({ date, name: "Eid" })),
    }]);
    await expect(panel.getByText(C.isDefault)).toHaveCount(0);
    await expect(save).toBeDisabled();
  });

  test("what someone else saved meanwhile isn't dropped", async ({ page }) => {
    const mine = { date: "2099-01-01", name: "Mine" };
    const theirs = { date: "2099-02-02", name: "Theirs" };
    const { now, panel, save } = await open(page, { ...DEFAULTS, is_default: false });
    await panel.getByLabel(C.firstDay, { exact: true }).fill(mine.date);
    await panel.getByLabel(C.holidayName, { exact: true }).fill(mine.name);
    await panel.getByRole("button", { name: C.addHoliday, exact: true }).click();

    now.stored = { ...now.stored, work_end: "16:00", holidays: [theirs] };
    await save.click();
    await expect(panel.getByRole("alert").filter({ hasText: C.conflictTitle })).toBeVisible();
    expect(now.saved).toEqual([]);
    await expect(save).toBeDisabled();

    await panel.getByRole("button", { name: C.merge }).click();
    await expect(panel.getByRole("listitem")).toHaveCount(2);
    await save.click();
    await expect(page.getByText(C.saved)).toBeVisible();
    expect(now.saved[0]).toMatchObject({ work_end: "16:00", holidays: [mine, theirs] });
  });

  test("errors are on their field, past holidays are folded away, and leaving asks", async ({ page }) => {
    const { now, panel, save } = await open(page, { ...DEFAULTS, is_default: false, holidays: [{ date: "2020-01-07", name: "Long ago" }] });
    await expect(panel.getByText(C.noneUpcoming)).toBeVisible();
    await expect(panel.locator('input[value="Long ago"]')).toBeHidden();
    await panel.getByText("1 past holiday").click();
    await expect(panel.locator('input[value="Long ago"]')).toBeVisible();

    await panel.getByLabel(C.to, { exact: true }).fill("08:00");
    await expect(panel.getByText(C.hoursOrder)).toBeVisible();
    await expect(save).toBeDisabled();
    await panel.getByLabel(C.to, { exact: true }).fill("15:00");
    now.refuse = { status: 422, json: { error: "calendars.unknown_timezone", detail: "No such timezone" } };
    await save.click();
    await expect(panel.getByRole("alert").filter({ hasText: "No such timezone" })).toBeVisible();
    await expect(panel.getByLabel(C.timezone, { exact: true })).toHaveAttribute("aria-invalid", "true");

    await page.getByRole("link", { name: "Employees", exact: true }).click();
    await answer(page, enCanvas.leave.title, enCanvas.leave.stay).click();
    await expect(page).toHaveURL(/\/organisation$/);
    await expect(panel.getByLabel(C.to, { exact: true })).toHaveValue("15:00");
  });

  test("on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { panel } = await open(page, { ...DEFAULTS, holidays: [{ date: "2099-01-07", name: "A holiday with quite a long name in it" }] });
    await expect(panel.getByRole("listitem")).toHaveCount(1);
    const box = (await panel.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(391);
  });

  test("the days and the merge, without a page", () => {
    // over the change to summer time, a month's end and a leap day
    expect(daysBetween("2028-02-28", "2028-03-01", 500)).toEqual(["2028-02-28", "2028-02-29", "2028-03-01"]);
    expect(daysBetween("2028-03-02", "2028-03-01", 500)).toEqual([]);
    const base = { ...DEFAULTS, holidays: [{ date: "2027-01-01", name: "a" }, { date: "2027-01-02", name: "b" }] };
    const merged = mergeCalendars(
      base,
      { ...base, weekend_days: [6], holidays: [{ date: "2027-01-02", name: "renamed" }] },
      { ...base, timezone: "UTC", holidays: [...base.holidays, { date: "2027-01-03", name: "theirs" }] },
    );
    expect(merged).toMatchObject({ weekend_days: [6], timezone: "UTC" });
    // the one I removed stays removed, the one they added stays
    expect(merged.holidays).toEqual([{ date: "2027-01-02", name: "renamed" }, { date: "2027-01-03", name: "theirs" }]);
  });
});

// ── E10: Teams ──────────────────────────────────────────────────────────────

test("a Teams test that succeeds isn't taken for working messages", async ({ page }) => {
  const T = enOrganisation.teams;
  await mock(page, "/teams", { GET: () => ({ configured: true, webhook_masked: "••••cret", channel_on: false }) });
  await mock(page, "/teams/test", { POST: () => ({ ok: true, error: null }) });
  await page.goto("/organisation");
  const panel = page.getByRole("region", { name: T.title, exact: true });
  await expect(panel.getByText(T.channelOff)).toBeVisible();
  await panel.getByRole("button", { name: T.test, exact: true }).click();
  await expect(page.getByText(T.testOkOff)).toBeVisible();
  await expect(page.getByText(T.testOk, { exact: true })).toHaveCount(0);
});

// ── E2: templates ───────────────────────────────────────────────────────────

const TEMPLATE = {
  key: "leave_request", name: "Leave request", description: "The manager approves, then HR.",
  document: {
    schema: "workflow/1.0", edges: [],
    nodes: [
      { id: "start", type: "trigger", name: "Sent", position: { x: 0, y: 0 }, config: { events: ["submission.submitted"], form_id: null, filter: null, fields: {} } },
      {
        id: "hr", type: "approval", name: "HR approval", position: { x: 0, y: 200 },
        config: {
          approvers: [{ kind: "role", of: "requester", role_id: null, unit_id: null }], mode: "any", on_reject: "route",
          comment_required_on_reject: true, channels: ["in_app"],
          deadline: {
            amount: 24, unit: "hours", clock: "business", remind_at_percent: 75,
            escalation: { kind: "reassign", to: { kind: "unit_head", of: "requester", unit_id: null } },
          },
        },
      },
    ],
  },
  choose: [
    { node_id: "start", field: "config.form_id", kind: "form" },
    { node_id: "hr", field: "config.approvers.0.role_id", kind: "role" },
    { node_id: "hr", field: "config.approvers.0.unit_id", kind: "unit" },
    { node_id: "hr", field: "config.deadline.escalation.to.unit_id", kind: "unit" },
  ],
} as WorkflowTemplate;

test.describe("start from a template", () => {
  const W = enWorkflows.list.templates;

  test("everything it needs is asked for, and is in the workflow that is made", async ({ page }) => {
    const sent: any[] = [];
    await mock(page, "/workflows/templates", { GET: () => [TEMPLATE] });
    await mock(page, "/lookups/forms", { GET: () => [{ id: 11, name: "Leave form" }] });
    await mock(page, "/lookups/roles", { GET: () => [{ id: 22, name: "HR officer" }] });
    await mock(page, "/lookups/units", { GET: () => [{ id: 33, name: "HR unit" }, { id: 44, name: "Head office" }] });
    await mock(page, "/workflows", {
      GET: () => ({ items: [], total: 0, limit: 10, offset: 0 }),
      POST: (route) => {
        sent.push(route.request().postDataJSON());
        return { status: 201, json: { id: 987654321 } };
      },
    });
    await page.goto("/workflow");
    await page.getByRole("button", { name: W.open, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /Leave request/ }).click();
    await expect(dialog.getByText(W.fillHint)).toBeVisible();

    // nothing chosen: nothing is made
    await dialog.getByRole("button", { name: W.submit, exact: true }).click();
    await expect(dialog.getByText(W.needed, { exact: true })).toHaveCount(4);
    expect(sent).toEqual([]);

    const pick = async (label: string, name: string) => {
      await dialog.getByRole("button", { name: new RegExp(`^${label.replace("{step}", "HR approval")}: `) }).click();
      await dialog.getByRole("button", { name, exact: true }).click();
    };
    await pick(W.field.form, "Leave form");
    await pick(W.field.role, "HR officer");
    await pick(W.field.unit, "HR unit");
    // Escape closes the open list, not the dialog
    await dialog.getByRole("button", { name: new RegExp("^HR approval, when nobody") }).click();
    await dialog.getByRole("searchbox").press("Escape");
    await expect(dialog.getByRole("searchbox")).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await pick(W.field.escalation, "Head office");
    await expect(dialog.getByText(W.needed, { exact: true })).toHaveCount(0);

    await dialog.getByRole("button", { name: W.submit, exact: true }).click();
    await page.waitForURL(/\/workflow\/987654321$/);
    expect(sent).toHaveLength(1);
    expect(sent[0].name).toBe("Leave request");
    const [start, hr] = sent[0].document.nodes;
    expect(start.config.form_id).toBe(11);
    expect(hr.config.approvers[0]).toMatchObject({ role_id: 22, unit_id: 33 });
    expect(hr.config.deadline.escalation.to.unit_id).toBe(44);
  });

  test("one that isn't filled in is never made, without a page", () => {
    expect(() => fillTemplate(TEMPLATE, {})).toThrow();
    expect(TEMPLATE.document.nodes[0].config).toMatchObject({ form_id: null }); // the template itself stays
  });
});

test.describe("who only reads workflows", () => {
  test.use({ storageState: USERS.agent.storage });

  test("isn't offered a template", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("permissions", JSON.stringify({ "workflows:read": true })));
    await mock(page, "/workflows", { GET: () => ({ items: [], total: 0, limit: 10, offset: 0 }) });
    await page.goto("/workflow");
    await expect(page.getByText(enWorkflows.list.empty)).toBeVisible();
    await expect(page.getByRole("button", { name: enWorkflows.list.templates.open })).toHaveCount(0);
  });
});

// ── B6: the "form" step, which runs since T4.1.5 ────────────────────────────

test("a draft with a form step saved before it had all its settings opens, and says what to fix; the palette has it", async ({ page }) => {
  const id = 987654322;
  const why = "Choose the form";
  await mock(page, `/workflows/${id}`, {
    GET: () => ({
      id, name: "Old draft", description: null, status: "draft", version: null, created_by: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(), draft_etag: "e1", has_unpublished_changes: true,
      document: {
        schema: "workflow/1.0", edges: [],
        nodes: [{ id: "ask", type: "form", name: "Fill in the rest", position: { x: 0, y: 0 }, config: { form_id: null, assignee: null } }],
      },
    }),
  });
  await mock(page, `/workflows/${id}/references`, { GET: () => ({ forms: {}, roles: {}, units: {}, employees: {}, workflows: {} }) });
  await mock(page, `/workflows/${id}/check`, {
    POST: () => ({ issues: [{ code: "workflow_checks.form_missing", node_id: "ask", edge_id: null, field: "config.form_id", message: why }] }),
  });
  await page.goto(`/workflow/${id}`);
  await expect(page.getByText("Fill in the rest").first()).toBeVisible();
  const add = (type: string) => page.getByRole("button", { name: enCanvas.palette.add.replace("{type}", type), exact: true });
  await expect(add(enWorkflows.nodeType.task)).toBeVisible();
  await expect(add(enWorkflows.nodeType.form)).toBeVisible();
  // set up on the canvas with T4.3.6
  await expect(add(enWorkflows.nodeType.sub_workflow)).toHaveCount(1);
  await page.getByRole("button", { name: enCanvas.header.check, exact: true }).click();
  await expect(page.getByRole("region", { name: enCanvas.issues.title }).getByText(why)).toBeVisible();
});

// ── B2 and B4: a response ───────────────────────────────────────────────────

const SUBMISSION = 987654323;
const response = (more: object) => ({
  id: SUBMISSION, form_id: 1, status: "submitted", started_at: "2026-12-01T08:00:00Z", expires_at: null,
  submitted_at: "2026-12-01T08:05:00Z", attempt_number: 1, results_revealed: true, score: null, customer_id: null,
  user_id: null, submitter_name: null, form_name: "Leave form", anonymous: false, scored: false, review: null, decision: null, ...more,
});
const REASON = "Too many people are away that week";

test.describe("the sender", () => {
  const D = enSubmissions.decision;
  const detail = (decision: object | null) => response({ answers: null, fields: [], sections: [], decision });

  test("sees the decision in the list, and the reason of a rejection", async ({ page }) => {
    const items = [
      response({ id: 1, decision: { status: "pending", reason: null, decided_at: null } }),
      response({ id: 2, decision: { status: "approved", reason: null, decided_at: "2026-12-02T08:00:00Z" } }),
      response({ id: 3, decision: { status: "rejected", reason: REASON, decided_at: "2026-12-02T08:00:00Z" } }),
      response({ id: 4 }),
    ];
    await mock(page, "/submissions/mine", { GET: () => ({ items, total: 4, limit: 10, offset: 0 }) });
    await page.goto("/submissions/mine");
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText(D.pending);
    await expect(rows.nth(1)).toContainText(D.approved);
    await expect(rows.nth(2)).toContainText(D.rejected);
    await expect(rows.nth(2)).toContainText(REASON);
    await expect(rows.nth(3)).not.toContainText(D.pending);
  });

  test("sees it on the response itself, in Arabic too", async ({ page }) => {
    await mock(page, `/submissions/${SUBMISSION}/detail`, {
      GET: () => detail({ status: "rejected", reason: REASON, decided_at: "2026-12-02T08:00:00Z" }),
    });
    await page.goto(`/submissions/${SUBMISSION}`);
    const panel = page.getByRole("region", { name: D.title, exact: true });
    await expect(panel).toContainText(D.rejected);
    await expect(panel).toContainText(REASON);
    await speak(page, "ar");
    await page.reload();
    await expect(page.getByRole("region", { name: arSubmissions.decision.title, exact: true })).toContainText(arSubmissions.decision.rejected);
  });

  test("a response without a decision says nothing of one", async ({ page }) => {
    await mock(page, `/submissions/${SUBMISSION}/detail`, { GET: () => detail(null) });
    await page.goto(`/submissions/${SUBMISSION}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("region", { name: D.title, exact: true })).toHaveCount(0);
  });
});

test.describe("a reviewer", () => {
  const R = enSubmissions.review;
  const review = (more: object) => ({
    status: "in_review", assignee_id: null, assignee_name: null, due_at: null, overdue: false, reviewed_at: null, reviewed_by: null,
    reason: null, by_workflow: false, ...more,
  });

  async function open(page: Page, by_workflow: boolean) {
    // its questions are shown to a reviewer: one that has none left has its key only
    const field = { id: 1, order: 0, type: "text", is_required: false, score_weight: 0, question: "Why?" };
    await mock(page, `/submissions/${SUBMISSION}/detail`, {
      GET: () => response({ answers: { 1: "Because" }, fields: [field], sections: [], can_review: true, can_grade: false }),
    });
    await mock(page, `/submissions/${SUBMISSION}`, { GET: () => response({ review: review({ by_workflow }) }) });
    await page.goto(`/submissions/${SUBMISSION}`);
    return page.getByRole("region", { name: R.title, exact: true });
  }

  test("can't decide a response that a workflow holds, but may say who looks at it and by when", async ({ page }) => {
    const panel = await open(page, true);
    await expect(panel.getByText(R.byWorkflow)).toBeVisible();
    await expect(panel.getByRole("link", { name: R.openTasks })).toHaveAttribute("href", "/tasks");
    await expect(panel.getByRole("button", { name: R.approve, exact: true })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: R.reject, exact: true })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: R.saveDetails })).toBeEnabled();
  });

  test("a workflow that took it meanwhile takes the buttons away", async ({ page }) => {
    const panel = await open(page, false);
    await mock(page, `/submissions/${SUBMISSION}/review`, {
      PUT: () => ({ status: 409, json: { error: "submissions.review_by_workflow", detail: "A workflow decides it" } }),
    });
    await panel.getByRole("button", { name: R.approve, exact: true }).click();
    await expect(page.getByText("A workflow decides it", { exact: true })).toBeVisible();
    await expect(panel.getByText(R.byWorkflow)).toBeVisible();
    await expect(panel.getByRole("button", { name: R.approve, exact: true })).toHaveCount(0);
  });
});

test.describe("the comment of an approval", () => {
  const W = enTasks.commentReaders;
  const TASK = 987654324;

  async function open(page: Page, more: object) {
    await mock(page, `/workflow-tasks/${TASK}`, {
      GET: () => ({
        id: TASK, kind: "approval", status: "open", title: "Manager approval", instance_id: 1, workflow_name: "Leave", form_name: "Leave form",
        submission_id: SUBMISSION, requester: { id: 5, name: "Salma Sender" }, assignee: null, opened_at: "2026-12-01T08:05:00Z",
        due_at: null, overdue_at: null, outcome: null, decided_at: null, instructions: "", mode: "any",
        comment_required_on_reject: true, returns_on_reject: false, can_claim: false, can_decide: true, can_resubmit: false,
        can_reassign: false, comment: null, request: null,
        why: { rule: null, of: null, levels: null, path: [], role: null, unit: null, conditions: [], reassigned: [] }, ...more,
      }),
    });
    await mock(page, `/workflow-tasks/${TASK}/history`, { GET: () => [] });
    await page.goto(`/tasks/${TASK}`);
    await expect(page.getByRole("heading", { name: "Manager approval" })).toBeVisible();
  }

  test("says that the sender reads it when it is rejected", async ({ page }) => {
    await open(page, {});
    await expect(page.getByText(W.reject)).toBeVisible();
  });

  test("on an anonymous response, says nothing of a sender", async ({ page }) => {
    await open(page, { requester: null });
    await expect(page.getByText(W.noSender)).toBeVisible();
    await expect(page.getByText(W.reject)).toHaveCount(0);
  });
});

// ── E5: an employee's open tasks ────────────────────────────────────────────

test.describe("changing an employee who has open tasks", () => {
  const O = enEmployees.openTasks;
  const PERSON = {
    id: 987654325, first_name: "Omar", last_name: "Officer", username: "omar", email: "omar@example.com", is_active: true,
    role_id: null, role_name: null, unit_id: null, unit_name: null, manager_id: null, manager_name: null, organisation_id: 1, assigned_units: [],
  };

  async function open(page: Page, tasks: object) {
    const sent: any[] = [];
    let asked = 0;
    await mock(page, "/employees", { GET: () => ({ items: [PERSON], total: 1, limit: 10, offset: 0 }) });
    await mock(page, `/employees/${PERSON.id}/open-tasks`, { GET: () => { asked += 1; return tasks; } });
    await mock(page, `/employees/${PERSON.id}`, { PATCH: (route) => { sent.push(route.request().postDataJSON()); return PERSON; } });
    await mock(page, `/employees/${PERSON.id}/chain`, { GET: () => [] });
    await mock(page, `/employees/${PERSON.id}/reports`, { GET: () => [] });
    await page.goto("/employees");
    await page.getByRole("button", { name: enTable.edit, exact: true }).click();
    const form = page.locator("div.fixed").filter({ has: page.getByRole("heading", { name: enEmployees.edit, exact: true }) });
    return { form, sent, asked: () => asked, save: form.getByRole("button", { name: enCommon.save, exact: true }) };
  }

  test("deactivating says how many wait, and links to them", async ({ page }) => {
    const { form, sent, save } = await open(page, { count: 3 });
    await form.getByLabel(enEmployees.fields.active).uncheck();
    await save.click();
    const question = page.getByRole("alertdialog", { name: O.title });
    await expect(question).toContainText("3 open tasks wait for Omar Officer.");
    await expect(question).toContainText(O.deactivate);
    expect(sent).toEqual([]);
    await question.getByRole("button", { name: enCommon.cancel, exact: true }).click();
    await expect(form.getByRole("link", { name: O.link })).toHaveAttribute("href", "/tasks?scope=all");

    await save.click();
    await answer(page, O.title, O.confirm).click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ is_active: false });
  });

  test("a count that can't be had doesn't stop the change, and a new name asks nothing", async ({ page }) => {
    const first = await open(page, { status: 403, json: { detail: "no" } });
    await first.form.getByLabel(enEmployees.fields.active).uncheck();
    await first.save.click();
    await expect.poll(() => first.sent.length).toBe(1);
    expect(first.asked()).toBe(1);

    await page.getByRole("button", { name: enTable.edit, exact: true }).click();
    await first.form.locator("input[type=text]").first().fill("Omara");
    await first.save.click();
    await expect.poll(() => first.sent.length).toBe(2);
    expect(first.asked()).toBe(1);
  });
});

// ── E6: what publishing a form breaks ───────────────────────────────────────

test.describe("publishing a form", () => {
  const A = enWorkflows.affected;
  let api: APIRequestContext;
  let shelf: FormShelf;
  test.beforeAll(async () => {
    api = await signedInAs(USERS.orgAdmin.storage);
    shelf = new FormShelf(api);
  });
  test.afterAll(async () => {
    await shelf?.clear();
    await api?.dispose();
  });

  test("lists the live workflows and the dashboards it no longer fits, and nothing when it fits", async ({ page }) => {
    const form = await shelf.make({ submitter_type: ["employee"], fields: [{ question: "How many days?", type: "number", order: 0 }] });
    let found: object = {
      workflows: [{ id: 71, name: "Leave", issues: [{ code: "x", node_id: "c", edge_id: null, field: null, message: "The question days is gone" }] }],
      dashboards: [{ id: 72, name: "Leave this year" }],
    };
    let asked = 0;
    await mock(page, `/workflows/affected-by-form/${form.id}`, { GET: () => { asked += 1; return found; } });
    await page.goto(`/form/${form.id}`);
    const publish = page.getByRole("button", { name: enBuilder.publish.button, exact: true });
    await publish.click();
    const notice = page.getByRole("alert").filter({ hasText: A.title });
    await expect(notice.getByText("The question days is gone")).toBeVisible();
    await expect(notice.getByRole("link", { name: "Leave", exact: true })).toHaveAttribute("href", "/workflow/71");
    await expect(notice.getByRole("link", { name: "Leave this year" })).toHaveAttribute("href", "/visualisation/72");
    await expectNoSidewaysScroll(page, "the form with the notice");

    found = { workflows: [], dashboards: [] };
    await publish.click();
    await expect.poll(() => asked).toBe(2);
    await expect(notice).toHaveCount(0);
  });
});
