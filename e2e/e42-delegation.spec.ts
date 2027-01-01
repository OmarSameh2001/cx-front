import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { test, type Page } from "@playwright/test";

import arAudit from "../messages/ar/audit.json";
import arCommon from "../messages/ar/common.json";
import enAudit from "../messages/en/audit.json";
import enCommon from "../messages/en/common.json";
import enOrganisation from "../messages/en/organisation.json";
import { expectNoSidewaysScroll, ok, type MadeForm } from "./forms-e29";
import { AGAIN, answerTo, approvalDocument, expect, filled, signIn, TEXT, World, type Person } from "./workflows-e37";
import { API_URL, PASSWORD } from "./users";

// E4.2 in the browser: the delegation page, "on behalf of" on tasks, and
// pausing a deadline; and who may change the business calendar (T4.2.3). The
// API's own rules are in the curl scripts and cx-api/tests.
//
// All in throwaway organisations (the isolation fixture, tag e42deleg),
// removed at the end with their event_outbox rows. Every test delegates for
// somebody of its own, so no two delegations overlap by accident.

test.describe.configure({ mode: "default" });
test.setTimeout(3 * 60_000);

const T = TEXT.en.tasks;
const D = T.delegation;
const F = D.form;
const AR = TEXT.ar.tasks;
const SHOTS = process.env.E42_SHOTS;

const API_DIR = path.resolve(__dirname, "../../cx-api");
const PYTHON = process.env.E2E_API_PYTHON
  ?? path.join(API_DIR, process.platform === "win32" ? "venv/Scripts/python.exe" : "venv/bin/python");

async function python(code: string, ...args: (string | number)[]): Promise<string> {
  const { stdout } = await promisify(execFile)(PYTHON, ["-c", code, ...args.map(String)], {
    cwd: API_DIR, encoding: "utf8", timeout: 180_000, env: { ...process.env, PYTHONUTF8: "1" },
  });
  return stdout.trim().split(/\r?\n/).pop() ?? "";
}

// the part of the per-minute job that gives tasks back, for this organisation alone
const GIVE_BACK = `
import sys
import models
from db import system_session
from modules.workflows import returns
ORG = int(sys.argv[1])
with system_session() as db:
    due = [one for one in returns.due(db) if one[1] == ORG]
print(returns.run(due)["failed"])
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
    left = 0
    for table in ("event_outbox", "organisations", "task_delegations", "business_calendars"):
        column = "id" if table == "organisations" else "organisation_id"
        left += db.execute(text(f"SELECT count(*) FROM {table} WHERE {column} IN :ids")
                           .bindparams(bindparam("ids", expanding=True)), {"ids": [int(a) for a in sys.argv[1:]]}).scalar()
print(left)
`;

let world: World;
const extra: Person[] = [];
let sender: Person;
let deputy: Person;
let loner: Person; // alone in a unit: finds nobody
let mira: Person; // delegates all, then chosen
let oscar: Person; // refused forms
let tomas: Person; // switches tabs, errors
let nadia: Person; // the real flow
let petra: Person; // the admin acts for her
let boss: Person; // pauses
let pooled: Person; // a role's task
let arabic: Person;
let role: number;

type Flow = "leave" | "pause" | "pool";
const flows = {} as Record<Flow, { form: MadeForm; workflow: string }>;

/** Somebody with a name or a unit that World.hire can't give. */
async function hireAs(first: string, last: string, username: string, unit = world.fx.A.unit_id, by = world.admin): Promise<Person> {
  const email = `${username}_${world.run}@example.com`;
  await ok(await by.api.post("/employees", {
    data: { first_name: first, last_name: last, username: `${username}_${world.run}`, email, password: PASSWORD, unit_id: unit },
  }), 201);
  const person = await signIn(email);
  extra.push(person);
  return person;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  world = await World.open(browser, "e42deleg");
  role = await world.role(`Deciders ${world.run}`);
  const answering = await world.role(`Answers forms ${world.run}`, ["forms:read"]);
  sender = await world.hire("Salma", "Sender", { role_id: answering });
  deputy = await world.hire("Dina", "Deputy");
  mira = await world.hire("Mira", "Moss");
  oscar = await world.hire("Oscar", "Oak");
  tomas = await world.hire("Tomas", "Tern");
  nadia = await world.hire("Nadia", "Nile");
  petra = await world.hire("Petra", "Pine");
  boss = await world.hire("Bassem", "Boss");
  pooled = await world.hire("Hana", "Hart", { role_id: role });
  arabic = await hireAs("سارة", "الأحمد", "e42deleg_sara");
  const unit = await ok(await world.admin.api.post("/units", { data: { name: `Island ${world.run}`, type: "department", organisation_id: world.fx.A.org_id, parent_unit_id: world.fx.A.unit_id } }), 201);
  // the admin's units are read when signing in
  const again = await signIn(world.fx.A.email);
  extra.push(again);
  loner = await hireAs("Lina", "Loner", "e42deleg_lina", unit.id, again);

  const named = (p: Person) => ({ approvers: [{ kind: "employee", employee_id: p.id }] });
  const deadline = { amount: 48, unit: "hours", clock: "calendar" };
  const approvals: Record<Flow, object> = {
    leave: { ...named(nadia), deadline },
    pause: { ...named(boss), deadline },
    pool: { approvers: [{ kind: "role", role_id: role }], deadline },
  };
  const names: Record<Flow, string> = { leave: "Leave", pause: "Purchase", pool: "طلب إجازة Annual" };
  for (const flow of Object.keys(approvals) as Flow[]) {
    const form = await world.form({
      name: `${names[flow]} form ${world.run}`,
      fields: [{ key: "days", question: "How many days?", type: "number", is_required: true, order: 0 }],
    });
    const workflow = `${names[flow]} ${world.run}`;
    await world.workflow(workflow, approvalDocument(form, approvals[flow]), true);
    flows[flow] = { form, workflow };
  }
  // "leave": so that Nadia has a workflow to choose
  for (const flow of ["leave", "pause", "pool"] as Flow[]) {
    await world.respond(sender, flows[flow].form, { [flows[flow].form.f("How many days?")]: 5 });
  }
  await world.runEngine();
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(5 * 60_000);
  if (!world) return;
  const ids = [world.fx.A.org_id, world.fx.B.org_id];
  await Promise.all(extra.map((p) => p.api.dispose()));
  await world.remove();
  await python(FORGET_EVENTS, ...ids);
  expect(await python(FORGET_EVENTS, ...ids), "rows left of the test organisations").toBe("0");
});

// ── the page ────────────────────────────────────────────────────────────────

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const form = (page: Page) => page.locator('form[aria-labelledby="delegation-new"]');
const cards = (page: Page) => page.getByRole("listitem").filter({ has: page.locator("h3") });
const delegatePicker = (page: Page) => page.locator("#delegation-delegate");
const employeePicker = (page: Page) => page.locator("#delegation-employee");

/** What a datetime-local input takes: local time, this many hours from now. */
function local(hours: number): string {
  const at = new Date(Date.now() + hours * 3_600_000);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

async function choose(page: Page, picker: ReturnType<typeof delegatePicker>, name: string) {
  await picker.click();
  await page.getByRole("searchbox").fill(name.split(" ")[0]);
  await page.getByRole("listitem").getByRole("button").filter({ hasText: name }).click();
  await expect(picker).toContainText(name);
}

const listed = async (who: Person, query = "scope=mine") =>
  (await ok(await who.api.get(`/delegations?${query}`, AGAIN))).items as {
    id: number; status: string; workflows: { name: string }[] | null; delegate: { id: number }; employee: { id: number };
  }[];

const delegate = async (who: Person, to: Person, more: object = {}) =>
  ok(await who.api.post("/delegations", {
    data: { delegate_id: to.id, ends_at: new Date(Date.now() + 72 * 3_600_000).toISOString(), ...more },
  }), 201);

const creations = (page: Page) => {
  const sent: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && r.url() === `${API_URL}/delegations`) sent.push(r.postData() ?? ""); });
  return sent;
};

async function end(page: Page, card: ReturnType<typeof cards>) {
  await card.getByRole("button", { name: D.end.button, exact: true }).click();
  await answerTo(page, D.end.confirmTitle, D.end.confirm).click();
  await expect(page.getByText(D.end.done)).toBeVisible();
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

test("an employee delegates all workflows, then chosen ones, sees them listed and ends one after confirming", async () => {
  const page = await world.page(mira, "/tasks");
  await page.getByRole("link", { name: D.title, exact: true }).click();
  await page.waitForURL("**/tasks/delegation");
  await expect(page.getByText(D.empty)).toBeVisible();
  // not an admin: nobody to choose "for whom", nobody else's to see
  await expect(employeePicker(page)).toHaveCount(0);
  await expect(button(page, D.scope.all)).toHaveCount(0);

  await choose(page, delegatePicker(page), deputy.name);
  await form(page).getByLabel(F.until).fill(local(24));
  await button(page, F.submit).click();
  await expect(page.getByText(F.saved)).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page)).toContainText(`You delegated to ${deputy.name}`);
  await expect(cards(page)).toContainText(D.allWorkflows);
  await expect(cards(page)).toContainText(D.status.active);
  await expect(delegatePicker(page)).toContainText(F.delegatePlaceholder);
  await expect(form(page).getByLabel(F.until)).toHaveValue("");

  // what is asked first
  await button(page, D.end.button).click();
  await answerTo(page, D.end.confirmTitle, enCommon.cancel).click();
  expect((await listed(mira))[0].status).toBe("active");
  await end(page, cards(page));
  await expect(page.getByText(D.empty)).toBeVisible();
  await button(page, D.past).click();
  await expect(cards(page)).toContainText(D.status.ended);
  await expect(cards(page)).toContainText(D.endedAt);
  await expect(cards(page).getByRole("button", { name: D.end.button })).toHaveCount(0);
  await button(page, D.current).click();

  // chosen workflows: she has none until something asks her
  await choose(page, delegatePicker(page), deputy.name);
  await form(page).getByLabel(F.until).fill(local(24));
  await form(page).getByLabel(F.chosen).check();
  await expect(form(page).getByText(F.noWorkflows)).toBeVisible();
  await button(page, F.submit).click();
  await expect(form(page).getByRole("alert")).toHaveText(F.needWorkflow);

  const theirs = await world.page(nadia, "/tasks/delegation");
  await choose(theirs, delegatePicker(theirs), deputy.name);
  await form(theirs).getByLabel(F.from).fill(local(24 * 30));
  await form(theirs).getByLabel(F.until).fill(local(24 * 31));
  await form(theirs).getByLabel(F.chosen).check();
  await form(theirs).getByLabel(flows.leave.workflow).check();
  await button(theirs, F.submit).click();
  await expect(theirs.getByText(F.saved)).toBeVisible();
  await expect(cards(theirs)).toContainText(flows.leave.workflow);
  await expect(cards(theirs)).toContainText(D.status.scheduled);
  await end(theirs, cards(theirs));
  await expect(theirs.getByText(D.empty)).toBeVisible();
});

test("refused forms say why, and what can't be right isn't sent", async () => {
  await delegate(oscar, deputy);
  const page = await world.page(oscar, "/tasks/delegation");
  const sent = creations(page);
  const alert = form(page).getByRole("alert");
  const until = form(page).getByLabel(F.until);
  const from = form(page).getByLabel(F.from);

  await button(page, F.submit).click();
  await expect(alert).toHaveText(F.needDelegate);
  await choose(page, delegatePicker(page), mira.name);
  await button(page, F.submit).click();
  await expect(alert).toHaveText(F.needUntil);

  // only the month of "From" typed
  await until.fill(local(48));
  await from.focus();
  await from.press("1");
  await from.press("2");
  await expect(from).toHaveValue("");
  expect(await from.evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true);
  await button(page, F.submit).click();
  await expect(alert).toHaveText(F.badTime);
  await from.fill("");

  await from.fill(local(48));
  await until.fill(local(24));
  await button(page, F.submit).click();
  await expect(alert).toHaveText(F.untilBeforeFrom);
  await from.fill("");
  await until.fill(local(-24));
  await button(page, F.submit).click();
  await expect(alert).toHaveText(F.untilPast);
  expect(sent).toEqual([]);

  // an overlap: the server says it
  await until.fill(local(24));
  await button(page, F.submit).click();
  await expect(alert).toContainText("already delegated for some of this time");
  expect(sent).toHaveLength(1);
  await expect(delegatePicker(page)).toContainText(mira.name);
  await expect(until).not.toHaveValue("");
});

test("an admin delegates for somebody else, sees everyone's, and clearing \"for whom\" drops himself as delegate", async () => {
  const admin = world.admin;
  const page = await world.page(admin, "/tasks/delegation");
  const sent = creations(page);

  await choose(page, employeePicker(page), petra.name);
  await choose(page, delegatePicker(page), admin.name);
  await form(page).getByRole("button", { name: enCommon.employeePicker.clear }).first().click();
  await expect(employeePicker(page)).toContainText(F.myself);
  await expect(delegatePicker(page)).toContainText(F.delegatePlaceholder);
  await form(page).getByLabel(F.until).fill(local(24));
  await button(page, F.submit).click();
  await expect(form(page).getByRole("alert")).toHaveText(F.needDelegate);
  expect(sent).toEqual([]);

  await choose(page, employeePicker(page), petra.name);
  await choose(page, delegatePicker(page), deputy.name);
  await button(page, F.submit).click();
  await expect(page.getByText(F.saved)).toBeVisible();
  await expect(button(page, D.scope.all)).toHaveAttribute("aria-pressed", "true");
  const card = cards(page).filter({ hasText: petra.name });
  await expect(card).toContainText(`${petra.name} delegated to ${deputy.name}`);
  await expect(card).toContainText(D.setBy);
  await button(page, D.scope.mine).click();
  await expect(cards(page).filter({ hasText: petra.name })).toHaveCount(0);
  await button(page, D.scope.all).click();
  await expect(card).toBeVisible();
  await shot(page, "delegation-admin-en");
  await end(page, card);
  expect((await listed(admin, "scope=all")).filter((d) => d.employee.id === petra.id)).toEqual([]);
});

test("somebody who can find nobody is told to ask an admin", async () => {
  const page = await world.page(loner, "/tasks/delegation");
  await expect(page.getByRole("note").filter({ hasText: F.nobody })).toBeVisible();
  await delegatePicker(page).click();
  await expect(page.getByText(enCommon.employeePicker.none)).toBeVisible();

  const other = await world.page(oscar, "/tasks/delegation");
  await expect(form(other)).toBeVisible();
  await delegatePicker(other).click();
  await expect(other.getByRole("listitem").getByRole("button").filter({ hasText: mira.name })).toBeVisible();
  await expect(other.getByText(F.nobody)).toHaveCount(0);
});

test("a task that opens goes to the delegate, who sees on whose behalf, until the delegation is ended", async () => {
  test.setTimeout(6 * 60_000);
  const { form: asked, workflow } = flows.leave;
  const said = filled(T.onBehalfOf, { name: nadia.name });
  const owner = await world.page(nadia, "/tasks/delegation");
  await choose(owner, delegatePicker(owner), deputy.name);
  await form(owner).getByLabel(F.until).fill(local(24));
  await button(owner, F.submit).click();
  await expect(owner.getByText(F.saved)).toBeVisible();

  const before = (await ok(await nadia.api.get("/workflow-tasks?limit=200", AGAIN))).items.map((t: { id: number }) => t.id);
  await world.respond(sender, asked, { [asked.f("How many days?")]: 6 });
  await world.runEngine();
  const task = await world.taskOf(deputy, workflow);
  const after = (await ok(await nadia.api.get("/workflow-tasks?limit=200", AGAIN))).items.map((t: { id: number }) => t.id);
  expect(after, "the owner got nothing new").toEqual(before);

  const page = await world.page(deputy, "/tasks");
  const card = page.getByRole("link").filter({ hasText: workflow });
  await expect(card).toContainText(said);
  await shot(page, "inbox-behalf-en");
  await card.click();
  await page.waitForURL(`**/tasks/${task.id}`);
  await expect(page.getByText(said).first()).toBeVisible();
  await page.getByText(T.history.title).click();
  await expect(page.getByRole("listitem").filter({ hasText: T.history.thisOne })).toContainText(said);
  await shot(page, "task-behalf-en");

  await owner.goto(`/tasks/${task.id}`);
  await expect(owner.getByText(T.notFound)).toBeVisible();

  await owner.goto("/tasks/delegation");
  await end(owner, cards(owner));
  expect(await python(GIVE_BACK, world.fx.A.org_id), "instances that failed to give back").toBe("0");

  await page.reload();
  await expect(page.getByText(T.notFound)).toBeVisible();
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: T.title, exact: true })).toBeVisible();
  await expect(page.getByText(T.emptyOpen, { exact: true }).or(page.getByRole("navigation", { name: T.paging }))).toBeVisible();
  await expect(page.locator(`a[href="/tasks/${task.id}"]`)).toHaveCount(0);
  await owner.goto(`/tasks/${task.id}`);
  await expect(button(owner, T.approve)).toBeVisible();
  await expect(owner.getByText(said)).toHaveCount(0);
});

test("the deadline is paused and resumed on the task page; without the right there is no button", async () => {
  const task = await world.taskOf(boss, flows.pause.workflow);
  const page = await world.page(boss, `/tasks/${task.id}`);
  await button(page, T.clock.pause).click();
  await expect(page.getByText(T.clock.pausedDone)).toBeVisible();
  await expect(page.getByText(T.paused, { exact: true }).first()).toBeVisible();
  await expect(button(page, T.clock.resume)).toBeVisible();
  await expect(button(page, T.clock.pause)).toHaveCount(0);
  await shot(page, "task-paused-en");
  await page.goto("/tasks");
  await expect(page.getByRole("link").filter({ hasText: flows.pause.workflow })).toContainText(T.paused);
  await shot(page, "inbox-paused-en");

  const arabicPage = await world.page(boss, `/tasks/${task.id}`, { lang: "ar" });
  await expect(arabicPage.getByText(AR.paused, { exact: true }).first()).toBeVisible();
  await expect(button(arabicPage, AR.clock.resume)).toBeVisible();
  await shot(arabicPage, "task-paused-ar");
  await arabicPage.setViewportSize({ width: 390, height: 844 });
  await expectNoSidewaysScroll(arabicPage, "a paused task on a phone");
  await shot(arabicPage, "task-paused-ar-phone");

  await page.goto(`/tasks/${task.id}`);
  await button(page, T.clock.resume).click();
  await expect(page.getByText(T.clock.resumedDone)).toBeVisible();
  await expect(page.getByText(T.paused, { exact: true })).toHaveCount(0);
  await expect(button(page, T.clock.pause)).toBeVisible();

  // a role's task nobody has taken: nobody of the role may stop its clock
  const pool = await world.taskOf(pooled, flows.pool.workflow);
  const theirs = await world.page(pooled, `/tasks/${pool.id}`);
  await expect(button(theirs, T.claim)).toBeVisible();
  await expect(button(theirs, T.clock.pause)).toHaveCount(0);
  expect((await pooled.api.post(`/workflow-tasks/${pool.id}/pause`)).status()).toBe(404);
  await button(theirs, T.claim).click();
  await expect(button(theirs, T.clock.pause)).toBeVisible();
});

for (const [what, scopeAfter] of [["the list of ended ones", D.past], ["everyone's", D.scope.all]] as const) {
  test(`switching tab while a save runs (${what}) leaves the list read, with the new delegation`, async () => {
    const forAnother = scopeAfter === D.scope.all;
    const who = forAnother ? world.admin : tomas;
    const page = await world.page(who, "/tasks/delegation");
    if (!forAnother) {
      // saved from "Ended"; back to the current ones while it saves
      await button(page, D.past).click();
    } else {
      await choose(page, employeePicker(page), tomas.name);
    }
    await choose(page, delegatePicker(page), deputy.name);
    const days = forAnother ? 24 * 40 : 24 * 20;
    await form(page).getByLabel(F.from).fill(local(days));
    await form(page).getByLabel(F.until).fill(local(days + 24));

    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route(`${API_URL}/delegations`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await held;
      await route.continue();
    });
    await button(page, F.submit).click();
    await expect(form(page).getByRole("button", { name: F.saving })).toBeDisabled();
    const read = page.waitForResponse((r) => r.url().startsWith(`${API_URL}/delegations?`) && r.request().method() === "GET");
    await button(page, forAnother ? D.scope.all : D.current).click();
    await read;
    release();
    await expect(page.getByText(F.saved)).toBeVisible();
    await expect(page.getByText(T.loading, { exact: true })).toHaveCount(0);
    await expect(cards(page).filter({ hasText: deputy.name }).filter({ hasText: forAnother ? tomas.name : D.status.scheduled }).first())
      .toBeVisible();
    for (const d of await listed(world.admin, "scope=all")) {
      if (d.employee.id === tomas.id) await ok(await world.admin.api.post(`/delegations/${d.id}/end`));
    }
  });
}

test("an error from the server and a lost connection keep what was typed", async () => {
  const page = await world.page(nadia, "/tasks/delegation");
  let mode: "error" | "lost" = "error";
  await page.route(`${API_URL}/delegations`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (mode === "lost") return route.abort("connectionfailed");
    await route.fulfill({
      status: 500, json: { detail: "The database is busy" },
      headers: { "access-control-allow-origin": "http://localhost:3000", "access-control-allow-credentials": "true" },
    });
  });
  await choose(page, delegatePicker(page), mira.name);
  const from = local(24 * 60);
  const until = local(24 * 61);
  await form(page).getByLabel(F.from).fill(from);
  await form(page).getByLabel(F.until).fill(until);
  await form(page).getByLabel(F.chosen).check();
  await form(page).getByLabel(flows.leave.workflow).check();
  const kept = async () => {
    await expect(delegatePicker(page)).toContainText(mira.name);
    await expect(form(page).getByLabel(F.from)).toHaveValue(from);
    await expect(form(page).getByLabel(F.until)).toHaveValue(until);
    await expect(form(page).getByLabel(flows.leave.workflow)).toBeChecked();
    await expect(button(page, F.submit)).toBeEnabled();
  };
  await button(page, F.submit).click();
  await expect(form(page).getByRole("alert")).toHaveText("The database is busy");
  await kept();
  mode = "lost";
  await button(page, F.submit).click();
  await expect(form(page).getByRole("alert")).toHaveText(enCommon.networkError);
  await kept();

  // a list that can't be read offers to try again
  let broken = true;
  await page.route((url) => url.href.startsWith(`${API_URL}/delegations?`), (route) =>
    broken ? route.abort("connectionfailed") : route.fallback());
  await button(page, D.past).click();
  await expect(page.getByText(D.loadFailed)).toBeVisible();
  broken = false;
  await button(page, T.retry).click();
  await expect(page.getByText(D.loadFailed)).toHaveCount(0);
});

test("in Arabic: right to left, everything translated, mixed names readable, nothing overflows on a phone", async () => {
  await delegate(arabic, deputy);
  await delegate(mira, arabic, { starts_at: new Date(Date.now() + 100 * 3_600_000).toISOString(), ends_at: new Date(Date.now() + 120 * 3_600_000).toISOString() });
  const page = await world.page(arabic, "/tasks/delegation", { lang: "ar" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).filter({ hasText: `فوّضت ${deputy.name}` })).toHaveCount(1);
  await expect(cards(page).filter({ hasText: `فوّضك ${mira.name}` })).toHaveCount(1);
  await shot(page, "delegation-ar");

  const whole = form(page).locator("..");
  const untranslated = async () => {
    let text = await whole.innerText();
    for (const name of [deputy.name, mira.name, arabic.name]) text = text.split(name).join("");
    return text.match(/[A-Za-z]{2,}/g) ?? [];
  };
  expect(await untranslated()).toEqual([]);
  await button(page, AR.delegation.form.submit).click();
  await expect(form(page).getByRole("alert")).toHaveText(AR.delegation.form.needDelegate);
  await choose(page, delegatePicker(page), deputy.name);
  await form(page).getByLabel(AR.delegation.form.until).fill(local(24));
  await button(page, AR.delegation.form.submit).click();
  // the server's words, in Arabic too
  await expect(form(page).getByRole("alert")).toContainText("مفوَّضة بالفعل");
  await cards(page).first().getByRole("button", { name: AR.delegation.end.button }).click();
  await expect(page.getByRole("alertdialog", { name: AR.delegation.end.confirmTitle })).toBeVisible();
  await expect(page.getByRole("alertdialog").getByRole("button", { name: arCommon.cancel, exact: true })).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: arCommon.cancel, exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoSidewaysScroll(page, "delegation in Arabic on a phone");
  await shot(page, "delegation-ar-phone");

  const english = await world.page(mira, "/tasks/delegation", { size: "phone" });
  await expect(cards(english).first()).toBeVisible();
  await expectNoSidewaysScroll(english, "delegation on a phone");
  await shot(english, "delegation-en-phone");
  const inbox = await world.page(arabic, "/tasks", { lang: "ar", size: "phone" });
  await expect(inbox.getByRole("link", { name: AR.delegation.title })).toBeVisible();
  await expectNoSidewaysScroll(inbox, "the inbox on a phone");
});

// ── the audit log ───────────────────────────────────────────────────────────

/** An approval that asks `owner`, who delegated to `to`, about a response just sent. */
async function delegated(tag: string, owner: Person, to: Person) {
  const made = await world.form({
    name: `${tag} form ${world.run}`,
    fields: [{ key: "days", question: "How many days?", type: "number", is_required: true, order: 0 }],
  });
  const workflow = `${tag} ${world.run}`;
  await world.workflow(workflow, approvalDocument(made, {
    approvers: [{ kind: "employee", employee_id: owner.id }], deadline: { amount: 48, unit: "hours", clock: "calendar" },
  }), true);
  await delegate(owner, to);
  await world.respond(sender, made, { [made.f("How many days?")]: 7 });
  await world.runEngine();
  return { form: made, workflow, task: await world.taskOf(to, workflow) };
}

const eventSelect = (page: Page, label: string) =>
  page.locator("label").filter({ has: page.getByText(label, { exact: true }) }).locator("select");
const entries = (page: Page) => page.locator("tbody tr").filter({ has: page.locator("td:nth-child(7)") });
/** The details of the only entry that is open. */
const detail = (page: Page, label: string) =>
  page.locator("tbody dl dt").filter({ hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd[1]");

test("the audit log names both people for a delegation and a delegated task, in English and Arabic", async () => {
  const layla = await hireAs("ليلى", "حسن", "e42deleg_layla");
  const { task } = await delegated("Audited", layla, deputy);
  for (const [lang, A] of [["en", enAudit], ["ar", arAudit]] as const) {
    const page = await world.page(world.admin, "/audit", { lang });
    await eventSelect(page, A.event).selectOption("delegation.created");
    const made = entries(page).filter({ hasText: A.actions.delegation.created }).filter({ hasText: layla.name });
    await expect(made).toHaveCount(1);
    await made.locator("td").nth(1).click();
    await expect(detail(page, A.people.employee_id)).toHaveText(layla.name);
    await expect(detail(page, A.people.delegate_id)).toHaveText(deputy.name);
    await expect(page.locator("tbody dl dd bdi")).toHaveCount(2);
    await shot(page, `audit-delegation-${lang}`);

    await eventSelect(page, A.event).selectOption("workflow.task_delegated");
    const moved = entries(page).filter({ hasText: new RegExp(`#${task.instance_id}(?!\\d)`) });
    await expect(moved).toHaveCount(1);
    await expect(moved).toContainText(A.actions.workflow.task_delegated);
    await moved.locator("td").nth(1).click();
    await expect(detail(page, A.people.from_employee)).toHaveText(layla.name);
    await expect(detail(page, A.people.to_employee)).toHaveText(deputy.name);
    await shot(page, `audit-task-${lang}`);
  }
});

test("on a form made anonymous afterwards, an admin sees no name of who has or decided the task", async () => {
  const quinn = await world.hire("Quinn", "Quartz");
  const rex = await world.hire("Rex", "Rook");
  const { form: made, workflow, task } = await delegated("Later", quinn, rex);
  await ok(await rex.api.post(`/workflow-tasks/${task.id}/pause`));
  await ok(await rex.api.post(`/workflow-tasks/${task.id}/resume`));
  await ok(await world.admin.api.patch(`/forms/${made.id}`, { data: { settings: { anonymous: true } } }));

  const names = [quinn.name, rex.name, "Quartz", "Rook"];
  // `about`: what speaks of this task; a list holds other tests' tasks too
  const nameless = async (page: Page, where: string, about = page.locator("body")) => {
    const html = await page.content();
    for (const name of names) expect(html, `${where}: ${name}`).not.toContain(name);
    await expect(about, where).not.toContainText("On behalf of");
    // no label left without its value
    for (const value of await page.locator("main dd, dl dd").allInnerTexts()) expect(value.trim(), where).not.toBe("");
    expect(await page.locator("body").innerText(), where).not.toMatch(/Who:\s*(\n|$)/);
    await expectNoSidewaysScroll(page, where);
  };

  const look = async (done: boolean) => {
    const stage = done ? "decided" : "open";
    const page = await world.page(world.admin, "/tasks?scope=all");
    if (done) await button(page, T.done).click();
    const card = page.locator(`a[href="/tasks/${task.id}"]`);
    await expect(card).toContainText(workflow);
    console.log(`card, ${stage}: ${(await card.innerText()).replace(/\n/g, " | ")}`);
    await nameless(page, `the card, ${stage}`, card);
    // hidden isn't the same as nobody's yet
    await expect(card).toContainText(T.notShown);
    await expect(card).not.toContainText(T.forRole);
    await card.click();
    await page.waitForURL(`**/tasks/${task.id}`);
    await page.getByText(T.history.title).click();
    const entry = page.getByRole("listitem").filter({ hasText: T.history.thisOne });
    await expect(entry).toBeVisible();
    console.log(`history, ${stage}: ${(await entry.innerText()).replace(/\n/g, " | ")}`);
    await nameless(page, `the task page and history, ${stage}`);
    await expect(entry).toContainText(T.notShown);
    await expect(page.locator("header").filter({ has: page.getByRole("heading", { level: 1 }) })).toContainText(T.notShown);
    await expect(page.getByText(T.forRole)).toHaveCount(0);
    await shot(page, `anonymous-task-${stage}`);

    const audit = await world.page(world.admin, "/audit");
    const answer = audit.waitForResponse((r) => r.url().includes("/audit/events") && r.url().includes("action_prefix=workflow."));
    await eventSelect(audit, enAudit.area).selectOption("workflow");
    const said = await (await answer).text();
    for (const name of ["Quartz", "Rook"]) expect(said, `the audit API, ${stage}`).not.toContain(name);
    const mine = entries(audit).filter({ hasText: new RegExp(`#${task.instance_id}(?!\\d)`) });
    await expect(mine.filter({ hasText: enAudit.actions.workflow.deadline_paused })).toHaveCount(1);
    await expect(mine.filter({ hasText: enAudit.actions.workflow.deadline_paused })).toContainText(enAudit.notShown);
    await expect(mine.filter({ hasText: enAudit.actions.workflow.task_delegated })).toHaveCount(0);
    for (const row of await mine.all()) {
      for (const name of names) await expect(row).not.toContainText(name);
      const opens = row.locator("td").first().locator("svg");
      if ((await opens.count()) === 0) continue;
      await row.locator("td").nth(1).click();
      const shown = audit.locator("tbody dl");
      for (const name of names) await expect(shown.filter({ hasText: name })).toHaveCount(0);
      for (const value of await audit.locator("tbody dl dd").allInnerTexts()) expect(value.trim()).not.toBe("");
      await row.locator("td").nth(1).click();
    }
    await shot(audit, `anonymous-audit-${stage}`);
  };

  await look(false);
  // who has it still knows, and for whom
  const theirs = await world.page(rex, `/tasks/${task.id}`);
  // in the header, and in the history
  await expect(theirs.getByText(filled(T.onBehalfOf, { name: quinn.name })).first()).toBeVisible();
  await button(theirs, T.approve).click();
  await expect(theirs.getByText(filled(T.savedAs, { outcome: T.outcome.approved }))).toBeVisible();
  await look(true);
});

// ── T4.2.3: the business calendar ───────────────────────────────────────────

test("an admin changes weekend, hours, timezone and holidays; somebody else can't", async () => {
  const C = enOrganisation.calendar;
  const page = await world.page(world.admin, "/organisation");
  const panel = page.getByRole("region", { name: C.title, exact: true });
  await expect(panel.getByLabel(C.from, { exact: true })).not.toHaveValue("");
  await panel.getByLabel(C.timezone, { exact: true }).click();
  await panel.getByRole("searchbox").fill("riyadh");
  await panel.getByRole("button", { name: "Asia/Riyadh", exact: true }).click();
  await panel.getByRole("checkbox", { name: "Saturday" }).uncheck();
  await panel.getByRole("checkbox", { name: "Sunday" }).check();
  await panel.getByLabel(C.from, { exact: true }).fill("10:00");
  await panel.getByLabel(C.to, { exact: true }).fill("18:00");
  await panel.getByLabel(C.firstDay, { exact: true }).fill("2099-03-29");
  await panel.getByLabel(C.holidayName, { exact: true }).fill("Eid");
  await panel.getByRole("button", { name: C.addHoliday, exact: true }).click();
  await panel.getByRole("button", { name: enCommon.save, exact: true }).click();
  await expect(page.getByText(C.saved)).toBeVisible();
  const saved = {
    timezone: "Asia/Riyadh", weekend_days: [5, 7], work_start: "10:00", work_end: "18:00",
    holidays: [{ date: "2099-03-29", name: "Eid" }],
  };
  expect(await ok(await world.admin.api.get("/business-calendar", AGAIN))).toMatchObject(saved);
  await page.reload();
  await expect(panel.getByLabel(C.to, { exact: true })).toHaveValue("18:00");
  await expect(panel.getByRole("checkbox", { name: "Sunday" })).toBeChecked();

  const theirs = await world.page(deputy, "/organisation");
  await expect(theirs.getByRole("heading").first()).toBeVisible();
  await expect(theirs.getByRole("region", { name: C.title, exact: true })).toHaveCount(0);
  const refused = await deputy.api.put("/business-calendar", { data: { ...saved, work_end: "11:00" } });
  expect(refused.status()).toBe(403);
  expect(await ok(await world.admin.api.get("/business-calendar", AGAIN))).toMatchObject(saved);
});
