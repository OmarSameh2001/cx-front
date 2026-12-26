import fs from "node:fs";

import { request, test, type Page } from "@playwright/test";

import enExam from "../messages/en/exam.json";
import enFiles from "../messages/en/files.json";
import enNavigation from "../messages/en/navigation.json";
import enPublic from "../messages/en/publicForm.json";
import { card, complaints, expectNoSidewaysScroll, ok, type MadeForm } from "./forms-e29";
import { AGAIN, answersTo, answerTo, approvalDocument, expect, filled, loseAnswers, TEXT, World, type Person } from "./workflows-e37";
import { PASSWORD } from "./users";

// E3.7 in the browser: the task inbox and the decision screen, and changing a
// returned response on the exam page. The rules of who may do what are in
// e2e/workflow-tasks-curl.sh and cx-api/tests.
//
// All in throwaway organisations (the isolation fixture, tag e37tasks). Every
// test has a form and a workflow of its own, all answered before the first
// one, so the engine runs once for all of them.

// one worker, but each test stands alone: a failure doesn't skip the others
test.describe.configure({ mode: "default" });
test.setTimeout(2 * 60_000);

const { tasks: T, canvas: C, common: COMMON } = TEXT.en;
// what the answers say, and nothing else on any page does
const SECRET = `Zanzibar${Date.now()}`;
const PDF = "application/pdf";
const ASK = "Approve the request";

let world: World;
let boss: Person;
let sender: Person;
let hr1: Person;
let hr2: Person;
let tara: Person; // signs out in her test
let judge: Person; // of the anonymous response, and of nothing else
let hidden: Person; // who sent that one
let outsider: Person;
let hrName: string;

type Flow = "approve" | "reject" | "back" | "pool" | "tab" | "anonymous" | "lost";
interface Made { form: MadeForm; workflow: string; submission: number; task: number }
const flows = {} as Record<Flow, Made>;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  world = await World.open(browser, "e37tasks");
  hrName = `HR ${world.run}`;
  const role = await world.role(hrName);
  boss = await world.hire("Bassem", "Boss");
  // answering a form in the app needs forms:read, as does opening a returned response
  const answering = await world.role("Answers forms", ["forms:read"]);
  sender = await world.hire("Salma", "Sender", { manager_id: boss.id, role_id: answering });
  hr1 = await world.hire("Hana", "Hart", { role_id: role });
  hr2 = await world.hire("Hadi", "Hill", { role_id: role });
  tara = await world.hire("Tara", "Turner");
  judge = await world.hire("Judy", "Judge");
  hidden = await world.hire("Zephyrine", "Quillfeather", { manager_id: boss.id });
  outsider = await world.hire("Omar", "Outsider", { role_id: answering });

  const manager = { approvers: [{ kind: "manager" }] };
  const named = (person: Person) => ({ approvers: [{ kind: "employee", employee_id: person.id }] });
  const approvals: Record<Flow, { approval: object; who: Person; from?: Person; form?: object }> = {
    approve: { approval: manager, who: boss },
    reject: { approval: { ...manager, comment_required_on_reject: true }, who: boss },
    back: { approval: { ...manager, comment_required_on_reject: true, on_reject: "return" }, who: boss },
    pool: { approval: { approvers: [{ kind: "role", role_id: role }] }, who: hr1 },
    tab: { approval: named(tara), who: tara },
    anonymous: { approval: named(judge), who: judge, from: hidden, form: { settings: { anonymous: true } } },
    lost: { approval: manager, who: boss },
  };
  const made = {} as Record<Flow, Omit<Made, "task">>;
  for (const flow of Object.keys(approvals) as Flow[]) {
    const { approval, from = sender, form: more = {} } = approvals[flow];
    const form = await world.form({
      name: `Form ${flow} ${world.run}`,
      fields: [
        { key: "days", question: "How many days?", type: "number", is_required: true, order: 0 },
        { key: "why", question: "Why?", type: "long_text", order: 1 },
        ...(flow === "back" ? [{ key: "proof", question: "Proof", type: "file", options: ["max_mb=1", `types=${PDF}`], order: 2 }] : []),
      ],
      ...more,
    });
    const workflow = `Flow ${flow} ${world.run}`;
    await world.workflow(workflow, approvalDocument(form, approval), true);
    const answers: Record<string, unknown> = {
      [form.f("How many days?")]: 5,
      // longer than a phone's screen, so its buttons would be out of view
      [form.f("Why?")]: `${SECRET}\n${"And one more reason.\n".repeat(80)}`,
    };
    if (flow === "back") answers[form.f("Proof")] = await upload(from, form, "first.pdf", "%PDF-1.4 first");
    made[flow] = { form, workflow, submission: await world.respond(from, form, answers) };
  }
  await world.runEngine();
  for (const flow of Object.keys(approvals) as Flow[]) {
    flows[flow] = { ...made[flow], task: (await world.taskOf(approvals[flow].who, made[flow].workflow)).id };
  }
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(3 * 60_000);
  await world?.remove();
});

/** Uploads a file as this person, as the browser does, and gives the answer it makes. */
async function upload(person: Person, form: MadeForm, name: string, text: string): Promise<object> {
  const start = await ok(await person.api.post("/files/uploads", {
    data: { purpose: "form_answer", name, content_type: PDF, size: text.length, form_id: form.id, field_id: form.f("Proof") },
  }), 201);
  // the storage gets no cookies of the app
  const storage = await request.newContext();
  const body = Buffer.from(text);
  const sent = start.upload.method === "PUT"
    ? await storage.put(start.upload.url, { headers: start.upload.headers, data: body })
    : await storage.post(start.upload.url, { multipart: { ...start.upload.fields, file: { name, mimeType: PDF, buffer: body } } });
  expect(sent.ok(), `the upload of ${name}: ${sent.status()}`).toBe(true);
  await storage.dispose();
  const file = await ok(await person.api.post(`/files/${start.file.id}/complete`));
  return { file_id: file.id, name: file.name, content_type: file.content_type, size: file.size };
}

const inInbox = (page: Page, workflow: string) => page.getByRole("link").filter({ hasText: workflow });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const saidSaved = (page: Page, outcome: string) => page.getByText(filled(T.savedAs, { outcome }));
const historyOf = async (person: Person, task: number): Promise<{ task_id: number; outcome: string | null; comment: string | null }[]> =>
  ok(await person.api.get(`/workflow-tasks/${task}/history`, AGAIN));

test("on a phone, a task is approved with a comment in two clicks, without scrolling", async () => {
  const { workflow, task, form } = flows.approve;
  const page = await world.page(boss, "/tasks", { size: "phone" });
  const quiet = complaints(page);
  await expect(inInbox(page, workflow)).toContainText(sender.name);
  await inInbox(page, workflow).click();
  await page.waitForURL(`**/tasks/${task}`);
  await expect(page.getByRole("heading", { name: ASK, exact: true })).toBeVisible();
  await expect(page.getByText(SECRET)).toBeVisible();

  // the answers are longer than the screen, and the buttons still in view
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeGreaterThan(300);
  const comment = page.getByLabel(T.commentOptional, { exact: true });
  for (const what of [comment, button(page, T.approve), button(page, T.reject)]) await expect(what).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expectNoSidewaysScroll(page, "a task on a phone");

  await page.evaluate(() => {
    const count = window as unknown as { clicks: number };
    count.clicks = 0;
    // one a person makes, and not the one a label passes on
    document.addEventListener("click", (e) => { if (e.isTrusted && e.detail > 0) count.clicks += 1; }, true);
  });
  await comment.click();
  await page.keyboard.type("Have a good time");
  await button(page, T.approve).click();
  await expect(saidSaved(page, T.outcome.approved)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { clicks: number }).clicks)).toBeLessThan(3);
  await expect(button(page, T.approve)).toHaveCount(0);
  expect((await historyOf(boss, task)).find((h) => h.task_id === task)).toMatchObject({ outcome: "approved", comment: "Have a good time" });

  // it moved from what is to do to what is done
  await page.getByRole("link", { name: T.backToInbox }).first().click();
  await expect(page.getByRole("heading", { name: T.title, exact: true })).toBeVisible();
  await expect(button(page, T.todo)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("navigation", { name: T.paging }).or(page.getByText(T.emptyOpen, { exact: true }))).toBeVisible();
  await expect(inInbox(page, workflow)).toHaveCount(0);
  await button(page, T.done).click();
  await expect(inInbox(page, workflow)).toContainText(T.outcome.approved);
  await expect(inInbox(page, workflow)).toContainText(form.name);
  expect(quiet).toEqual([]);
});

test("a rejection that needs a comment isn't sent without one", async () => {
  const { task } = flows.reject;
  const page = await world.page(boss, `/tasks/${task}`);
  const decisions: unknown[] = [];
  page.on("request", (r) => { if (r.url().endsWith("/decide")) decisions.push(r.postDataJSON()); });
  const comment = page.getByLabel(T.commentRequired, { exact: true });
  await button(page, T.reject).click();
  await expect(page.getByText(T.commentNeeded)).toBeVisible();
  await expect(comment).toBeFocused();
  await expect(comment).toHaveAttribute("aria-invalid", "true");
  await expect(button(page, T.returnToSender)).toHaveCount(0);
  // spaces are no comment either
  await comment.fill("   ");
  await button(page, T.reject).click();
  await expect(page.getByText(T.commentNeeded)).toBeVisible();
  expect(decisions).toEqual([]);

  await comment.fill("Not in January");
  await expect(page.getByText(T.commentNeeded)).toHaveCount(0);
  await button(page, T.reject).click();
  await expect(saidSaved(page, T.outcome.rejected)).toBeVisible();
  expect(decisions).toHaveLength(1);
  expect((await historyOf(boss, task)).find((h) => h.task_id === task)).toMatchObject({ outcome: "rejected", comment: "Not in January" });
});

test("a returned response is changed, sent again and approved, with its new file", async () => {
  test.setTimeout(5 * 60_000);
  const { task, form, workflow, submission } = flows.back;
  const reason = `The dates overlap ${world.run}`;

  await test.step("the manager returns it, which needs a reason", async () => {
    const page = await world.page(boss, `/tasks/${task}`);
    const comment = page.getByLabel(T.commentRequiredReturn, { exact: true });
    await button(page, T.returnToSender).click();
    await expect(page.getByText(T.commentNeededReturn)).toBeVisible();
    await expect(button(page, T.reject)).toHaveCount(0);
    await expect(comment).toBeFocused();
    await comment.fill(reason);
    await button(page, T.returnToSender).click();
    await expect(saidSaved(page, T.outcome.returned)).toBeVisible();
  });
  await world.runEngine();

  await test.step("the sender reads why, changes an answer and the file, and sends it again", async () => {
    const page = await world.page(sender, "/tasks");
    await expect(inInbox(page, workflow)).toContainText(T.kind.revision);
    await inInbox(page, workflow).click();
    await expect(page.getByText(T.returnedBecause)).toBeVisible();
    // (the history, still closed, has it too)
    await expect(page.getByText(reason).first()).toBeVisible();
    await expect(button(page, T.approve)).toHaveCount(0);
    await page.getByRole("link", { name: T.resubmit }).click();
    await page.waitForURL(new RegExp(`/exam/${form.id}\\?task=\\d+$`));

    const note = page.getByRole("note").filter({ hasText: enExam.returnedTitle });
    await expect(note).toContainText(reason);
    const why = card(page, form.f("Why?")).getByRole("textbox");
    await expect(why).toHaveValue(new RegExp(`^${SECRET}`));
    await why.fill("Moved to February");
    const proof = card(page, form.f("Proof"));
    await expect(proof.getByText("first.pdf")).toBeVisible();
    await proof.locator('input[type="file"]').setInputFiles({ name: "second.pdf", mimeType: PDF, buffer: Buffer.from("%PDF-1.4 second") });
    // uploads go to the storage from here, which can take several seconds
    await expect(proof.getByText("second.pdf")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: enPublic.saveChanges, exact: true }).click();
    await page.waitForURL(/\/tasks\/\d+$/);
    await expect(page.getByText(T.alreadyDone)).toBeVisible();
  });
  await world.runEngine();

  await test.step("the manager sees what changed, opens the file and approves", async () => {
    const again = await world.taskOf(boss, workflow);
    expect(again.id, "asked anew").not.toBe(task);
    expect(again.submission_id, "about the same response").toBe(submission);
    const page = await world.page(boss, `/tasks/${again.id}`);
    await expect(page.getByText("Moved to February")).toBeVisible();
    await expect(page.getByText(SECRET)).toHaveCount(0);
    await expect(page.getByText("first.pdf")).toHaveCount(0);
    const download = page.waitForEvent("download", { timeout: 30_000 });
    await page.getByRole("button", { name: filled(enFiles.downloadName, { name: "second.pdf" }) }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("second.pdf");
    expect(fs.readFileSync(await file.path(), "utf8")).toBe("%PDF-1.4 second");

    await button(page, T.approve).click();
    await expect(saidSaved(page, T.outcome.approved)).toBeVisible();
    await page.getByText(T.history.title).click();
    const entries = page.getByRole("listitem");
    await expect(entries.filter({ hasText: T.outcome.rejected }).filter({ hasText: reason })).toHaveCount(1);
    await expect(entries.filter({ hasText: T.outcome.resubmitted }).filter({ hasText: sender.name })).toHaveCount(1);
    await expect(entries.filter({ hasText: T.outcome.approved })).toHaveCount(1);
  });
});

test("why it came to me, its history, and taking a task that is anyone's in the role", async () => {
  const { task, workflow } = flows.pool;
  const theirs = await world.page(hr2, "/tasks");
  await expect(inInbox(theirs, workflow)).toContainText(T.forRole);

  const page = await world.page(hr1, `/tasks/${task}`);
  await page.getByText(T.why.title).click();
  await expect(page.getByText(filled(T.why.role, { role: hrName, unit: "A HQ" }))).toBeVisible();
  await expect(page.getByText(filled(T.why.conditionBranch, { title: "How long", branch: "Over 3 days" }))).toBeVisible();
  await page.getByText(T.history.title).click();
  const now = page.getByRole("listitem").filter({ hasText: T.history.thisOne });
  await expect(now).toContainText(T.history.waiting);
  await expect(now).toContainText(T.forRole);

  await button(page, T.claim).click();
  await expect(page.getByText(T.claimed)).toBeVisible();
  await expect(button(page, T.claim)).toHaveCount(0);
  await expect(button(page, T.approve)).toBeEnabled();
  expect((await ok(await hr1.api.get(`/workflow-tasks/${task}`, AGAIN))).assignee).toEqual({ id: hr1.id, name: hr1.name });

  // it is no longer the other's
  await button(theirs, T.refresh).click();
  await expect(inInbox(theirs, workflow)).toHaveCount(0);
  await theirs.goto(`/tasks/${task}`);
  await expect(theirs.getByText(T.notFound)).toBeVisible();
  await expect(theirs.getByText(SECRET)).toHaveCount(0);
});

test("when someone else signs in from another tab, the answers go and nothing can be decided", async () => {
  const { task } = flows.tab;
  const page = await world.page(tara, `/tasks/${task}`);
  await expect(page.getByText(SECRET)).toBeVisible();
  await page.getByLabel(T.commentOptional, { exact: true }).fill("Half a thought");
  const decisions: string[] = [];
  page.on("request", (r) => { if (r.url().endsWith("/decide")) decisions.push(r.url()); });

  const nothingLeft = async () => {
    await expect(page.getByRole("heading", { name: C.gone.accountTitle })).toBeVisible();
    await expect(page.getByText(SECRET)).toHaveCount(0);
    await expect(button(page, T.approve)).toHaveCount(0);
    const left = await page.content();
    for (const gone of [SECRET, "Half a thought", sender.name]) expect(left).not.toContain(gone);
  };

  const tab = await page.context().newPage();
  await tab.goto("/notifications");
  await tab.getByRole("button", { name: enNavigation.logout, exact: true }).click();
  await answerTo(tab, enNavigation.logoutConfirmTitle, enNavigation.logout).click();
  await expect(tab.getByRole("button", { name: enNavigation.logout, exact: true })).toHaveCount(0);
  await nothingLeft();
  await tab.goto("/login");
  await tab.getByLabel("Email address").fill(outsider.email);
  await tab.getByLabel("Password").fill(PASSWORD);
  await tab.getByRole("button", { name: "Login" }).click();
  await tab.waitForURL((url) => url.pathname === "/");
  await nothingLeft();

  // going on as the one who is signed in now: it isn't theirs
  await button(page, C.gone.accountReload).click();
  await expect(page.getByText(T.notFound)).toBeVisible();
  expect(await page.content()).not.toContain(SECRET);
  expect(decisions).toEqual([]);
  const open = await ok(await world.admin.api.get("/workflow-tasks?scope=all&limit=200", AGAIN));
  expect(open.items.map((t: { id: number }) => t.id)).toContain(task);
});

test("a task of another organisation, or of someone else, isn't available and tells nothing", async () => {
  const { task, workflow, form, submission } = flows.anonymous;
  for (const who of [world.stranger, outsider]) {
    let answers = async () => "";
    const page = await world.page(who, `/tasks/${task}`, {}, (p) => { answers = answersTo(p); });
    await expect(page.getByText(T.notFound)).toBeVisible();
    await expect(button(page, T.approve)).toHaveCount(0);
    // nor on the way to changing it
    await page.goto(`/exam/${form.id}?task=${task}`);
    await expect(page.getByText("Task not found")).toBeVisible();
    await page.goto("/tasks");
    await expect(page.getByText(T.emptyOpen, { exact: true })).toBeVisible();
    for (const where of [await page.content(), await answers()]) {
      for (const theirs of [SECRET, workflow, form.name, ASK, judge.name]) expect(where, who.name).not.toContain(theirs);
    }
    expect([403, 404]).toContain((await who.api.get(`/submissions/${submission}`, AGAIN)).status());
  }
});

test("who sent an anonymous response is nowhere on the page nor in what the API answers", async () => {
  const { task, workflow } = flows.anonymous;
  let answers = async () => "";
  const page = await world.page(judge, "/tasks", {}, (p) => { answers = answersTo(p); });
  await expect(inInbox(page, workflow)).toContainText(T.senderUnknown);
  await inInbox(page, workflow).click();
  await expect(page.getByText(SECRET)).toBeVisible();
  await expect(page.getByText(T.senderUnknown)).toBeVisible();
  await page.getByText(T.why.title).click();
  await expect(page.getByText(T.why.employee)).toBeVisible();
  await page.getByText(T.history.title).click();
  await expect(page.getByText(T.history.waiting)).toBeVisible();
  const pages = [await page.content()];

  await button(page, T.approve).click();
  await expect(saidSaved(page, T.outcome.approved)).toBeVisible();
  pages.push(await page.content());
  await page.goto("/tasks");
  await button(page, T.done).click();
  await expect(inInbox(page, workflow)).toContainText(T.senderUnknown);
  pages.push(await page.content());

  const said = await answers();
  expect(said, "the answers were really read").toContain(SECRET);
  expect(said).toContain(`/workflow-tasks/${task}/history`);
  const username = hidden.email.split("@")[0];
  for (const where of [...pages, said]) {
    for (const who of ["Zephyrine", "Quillfeather", hidden.email, username]) expect(where).not.toContain(who);
  }
});

test("a lost answer to Approve: pressing it again works, and it is decided once", async () => {
  const { task } = flows.lost;
  const page = await world.page(boss, `/tasks/${task}`);
  const decisions = await loseAnswers(page, `/workflow-tasks/${task}/decide`, "POST", 1);
  const comment = page.getByLabel(T.commentOptional, { exact: true });
  await comment.fill("Once is enough");
  await button(page, T.approve).click();
  await expect(page.getByText(COMMON.networkError)).toBeVisible();
  await expect(comment).toHaveValue("Once is enough");
  await expect(button(page, T.approve)).toBeEnabled();
  await button(page, T.approve).click();
  await expect(saidSaved(page, T.outcome.approved)).toBeVisible();

  expect(decisions.lost).toBe(1);
  expect(decisions.sent).toHaveLength(2);
  expect(decisions.sent[1], "the very same decision").toEqual(decisions.sent[0]);
  const read = await ok(await boss.api.get(`/workflow-tasks/${task}`, AGAIN));
  expect(read).toMatchObject({ status: "done", outcome: "approved", comment: "Once is enough" });
  const log = await ok(await world.admin.api.get(`/audit/records/workflow_instance/${read.instance_id}?limit=50`, AGAIN));
  expect(log.items.filter((i: { action: string }) => i.action === "workflow.task_decided")).toHaveLength(1);
});
