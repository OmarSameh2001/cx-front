import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect as baseExpect, test, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

import arAudit from "../messages/ar/audit.json";
import arCommon from "../messages/ar/common.json";
import arOrganisation from "../messages/ar/organisation.json";
import enAudit from "../messages/en/audit.json";
import enCommon from "../messages/en/common.json";
import enOrganisation from "../messages/en/organisation.json";
import { APP, expectNoSidewaysScroll, ok, speak, type Lang } from "./forms-e29";
import { createIsolationFixture, removeIsolationFixture, signedIn, type IsoFixture } from "./isolation-fixture";
import { API_URL, PASSWORD } from "./users";

// E3.6 in the browser: the Teams panel of the organisation page, the messages
// a workflow sends as the bell and the notifications page show them, and the
// new events of the audit log, all in English and in Arabic. What the API does
// with a webhook is in e2e/teams-curl.sh, with a calendar in
// e2e/business-calendar-curl.sh.
//
// All in a throwaway organisation (the isolation fixture, tag e36ui). A
// webhook is really saved and cleared, but never posted to: the test message
// is answered here. The workflow messages are written to the database as the
// engine writes them, without running a workflow, and read through the API.

// one worker, but each test stands alone: a failure doesn't skip the others
test.describe.configure({ mode: "default" });
test.setTimeout(2 * 60_000);
// the organisation page asks for a dozen things at once, slow on a fresh API
const expect = baseExpect.configure({ timeout: 15_000 });

const TAG = "e36ui";
const run = Date.now();
const VIEWER = `e36ui-viewer-${run}@example.com`;
const TEAMS = { en: enOrganisation.teams, ar: arOrganisation.teams };
const SLACK = enOrganisation.slack;
const COMMON = { en: enCommon, ar: arCommon };
const SIGNATURE = `sig${run}secret`;
const HOOK = `https://prod-07.westeurope.logic.azure.com/workflows/e36ui${run}/triggers/manual/paths/invoke?api-version=1&sv=1.0&sig=${SIGNATURE}`;
const MASKED = "••••cret";

type State = Awaited<ReturnType<BrowserContext["storageState"]>>;
type Teams = { configured: boolean; webhook_masked: string | null; channel_on: boolean };

let fx: IsoFixture;
let A: APIRequestContext;
let states: { admin: State; viewer: State };
const contexts: BrowserContext[] = [];
// for calls that may be repeated: the API closes a connection it hasn't heard
// from in a while, sometimes just as the next call goes out on it
const AGAIN = { maxRetries: 2 };

/** A page of its own for this user, in this language. */
async function open(
  browser: Browser, url: string, { who = "admin", lang = "en", phone = false }: { who?: "admin" | "viewer"; lang?: Lang; phone?: boolean } = {},
): Promise<Page> {
  const context = await browser.newContext({
    baseURL: APP, storageState: states[who], ...(phone ? { viewport: { width: 390, height: 844 } } : {}),
  });
  contexts.push(context);
  context.setDefaultTimeout(15_000);
  context.setDefaultNavigationTimeout(60_000);
  const page = await context.newPage();
  await speak(page, lang);
  await page.goto(url);
  return page;
}

/** Signs in on the real page, which keeps the user in localStorage too. */
async function stateOf(browser: Browser, email: string): Promise<State> {
  const context = await browser.newContext({ baseURL: APP, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await speak(page, "en");
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Login" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  const state = await context.storageState();
  await context.close();
  return state;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  fx = createIsolationFixture(TAG);
  A = await signedIn(fx.A.email);
  // someone who isn't an admin
  const all = await ok(await A.get("/roles/permissions"));
  const ids = (all as { id: number; resource: string; action: string }[])
    .filter((p) => p.resource === "units" && p.action === "read").map((p) => p.id);
  expect(ids).toHaveLength(1);
  const role = await ok(await A.post("/roles", { data: { name: `Viewer ${run}`, permission_ids: ids } }), 201);
  await ok(await A.post("/employees", {
    data: {
      first_name: "Vera", last_name: "Viewer", username: `e36ui_viewer_${run}`, email: VIEWER, password: PASSWORD,
      unit_id: fx.A.unit_id, role_id: role.id,
    },
  }), 201);
  states = { admin: await stateOf(browser, fx.A.email), viewer: await stateOf(browser, VIEWER) };
});

test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map((c) => c.close()));
});

test.afterAll(async () => {
  await A?.dispose();
  if (fx) removeIsolationFixture(TAG);
});

/** The button of a showConfirmToast question. */
const answer = (page: Page, title: string, button: string): Locator =>
  page.getByRole("alertdialog", { name: title }).getByRole("button", { name: button, exact: true });

/** Holds the matching requests until let go; says how many came. */
async function held(page: Page, method: string, reply: { status?: number; json: unknown }) {
  const seen = { count: 0, go: () => {} };
  const gate = new Promise<void>((resolve) => { seen.go = resolve; });
  await page.route(`${API_URL}/teams**`, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    seen.count += 1;
    await gate;
    await route.fulfill(reply);
  });
  return seen;
}

test.describe("the Teams panel", () => {
  const panelOf = (page: Page, lang: Lang = "en") => page.getByRole("region", { name: TEAMS[lang].title, exact: true });
  const stored = async (): Promise<Teams> => ok(await A.get("/teams", AGAIN));
  const set = async () => { await ok(await A.put("/teams", { ...AGAIN, data: { webhook_url: HOOK } })); };

  test.beforeEach(async () => { await ok(await A.delete("/teams", AGAIN)); });

  test("with nothing set, it only offers to save one", async ({ browser }) => {
    const page = await open(browser, "/organisation");
    const panel = panelOf(page);
    await expect(panel.getByText(TEAMS.en.none)).toBeVisible();
    await expect(panel.getByText(TEAMS.en.hint)).toBeVisible();
    await expect(panel.getByText(TEAMS.en.secretHint)).toBeVisible();
    const save = panel.getByRole("button", { name: enCommon.save, exact: true });
    await expect(save).toBeDisabled();
    await expect(panel.getByRole("button")).toHaveCount(1); // no test, no remove
    await panel.getByLabel(TEAMS.en.webhook).fill("   ");
    await expect(save).toBeDisabled();
    await panel.getByLabel(TEAMS.en.webhook).fill(HOOK);
    await expect(save).toBeEnabled();
  });

  test("a saved webhook is only shown masked, and its address is never sent back", async ({ browser }) => {
    const page = await open(browser, "/organisation");
    const bodies: Promise<string>[] = [];
    page.on("response", (r) => {
      if (r.url().startsWith(API_URL)) bodies.push(r.text().catch(() => "")); // a preflight has no body
    });
    const panel = panelOf(page);
    await panel.getByLabel(TEAMS.en.webhook).fill(HOOK);
    await panel.getByRole("button", { name: enCommon.save, exact: true }).click();
    await expect(page.getByText(TEAMS.en.saved)).toBeVisible();
    await expect(panel.getByText(TEAMS.en.current.replace("{masked}", MASKED))).toBeVisible();
    // the field is empty again, and now says that it replaces the one there
    await expect(panel.getByLabel(TEAMS.en.replace)).toHaveValue("");
    expect(await stored()).toMatchObject({ configured: true, webhook_masked: MASKED });

    await page.reload();
    await expect(panel.getByText(TEAMS.en.current.replace("{masked}", MASKED))).toBeVisible();
    await expect(panel.getByLabel(TEAMS.en.replace)).toHaveValue("");
    const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    const answers = (await Promise.all(bodies)).join("\n");
    expect(answers).toContain(MASKED); // the replies were really read
    for (const where of [await page.content(), kept, answers]) {
      expect(where).not.toContain(SIGNATURE);
      expect(where).not.toContain("logic.azure.com");
    }
  });

  test("a refused address says why, and can be corrected", async ({ browser }) => {
    const page = await open(browser, "/organisation");
    const panel = panelOf(page);
    const input = panel.getByLabel(TEAMS.en.webhook);
    const save = panel.getByRole("button", { name: enCommon.save, exact: true });
    let puts = 0;
    page.on("request", (r) => { if (r.method() === "PUT") puts += 1; });

    // not an address at all: the browser's own check stops it
    await input.fill("not an address");
    await save.click();
    expect(await input.evaluate((el: HTMLInputElement) => el.validity.typeMismatch)).toBe(true);
    expect(puts).toBe(0);

    const wrong = "https://evil.example.com/workflows/x/triggers/manual/paths/invoke?sig=x";
    await input.fill(wrong);
    await save.click();
    await expect(page.getByText(/That isn't a Teams webhook address/)).toBeVisible();
    await expect(panel.getByText(TEAMS.en.none)).toBeVisible();
    await expect(input).toHaveValue(wrong); // still there to correct
    await expect(input).toBeEnabled();
    await input.fill(HOOK);
    await input.press("Enter");
    await expect(page.getByText(TEAMS.en.saved)).toBeVisible();
    expect(puts).toBe(2);
  });

  test("the test message: sent, refused, unreachable and failed", async ({ browser }) => {
    await set();
    const page = await open(browser, "/organisation");
    const panel = panelOf(page);
    const button = panel.getByRole("button", { name: TEAMS.en.test, exact: true });
    // where the server doesn't send on Teams, it says that a good test means little
    const sent = (await stored()).channel_on ? TEAMS.en.testOk : TEAMS.en.testOkOff;
    const replies = [
      { reply: { json: { ok: true, error: null } }, says: sent },
      { reply: { json: { ok: false, error: "rejected" } }, says: TEAMS.en.testRejected },
      { reply: { json: { ok: false, error: "unreachable" } }, says: TEAMS.en.testUnreachable },
      { reply: { status: 409, json: { error: "teams.unreadable", detail: "Enter it again, please" } }, says: "Enter it again, please" },
    ];
    for (const { reply, says } of replies) {
      const calls = await held(page, "POST", reply);
      await button.click();
      const sending = panel.getByRole("button", { name: TEAMS.en.testing, exact: true });
      await expect(sending).toBeDisabled();
      // nothing else can be started meanwhile
      await expect(panel.getByRole("button", { name: enCommon.remove, exact: true })).toBeDisabled();
      await expect(panel.getByRole("textbox")).toBeDisabled();
      await sending.click({ force: true });
      calls.go();
      await expect(page.getByText(says)).toBeVisible();
      await expect(button).toBeEnabled();
      expect(calls.count).toBe(1);
      await page.unroute(`${API_URL}/teams**`);
    }
    await expect(panel.getByText(TEAMS.en.current.replace("{masked}", MASKED))).toBeVisible();
  });

  test("removing asks first, and cancel keeps it", async ({ browser }) => {
    await set();
    const page = await open(browser, "/organisation");
    const panel = panelOf(page);
    const remove = panel.getByRole("button", { name: enCommon.remove, exact: true });
    let deletes = 0;
    page.on("request", (r) => { if (r.method() === "DELETE") deletes += 1; });

    await remove.click();
    await expect(page.getByText(TEAMS.en.clearBody)).toBeVisible();
    await answer(page, TEAMS.en.clearTitle, enCommon.cancel).click();
    await expect(page.getByRole("alertdialog", { name: TEAMS.en.clearTitle })).toHaveCount(0);
    await expect(panel.getByText(TEAMS.en.current.replace("{masked}", MASKED))).toBeVisible();
    expect(deletes).toBe(0);
    expect((await stored()).configured).toBe(true);

    // the server fails: it is still set, and can be tried again
    await page.route(`${API_URL}/teams`, (route) => (route.request().method() === "DELETE"
      ? route.fulfill({ status: 500, json: { detail: "The server fell over" } }) : route.fallback()));
    await remove.click();
    await answer(page, TEAMS.en.clearTitle, enCommon.remove).click();
    await expect(page.getByText("The server fell over")).toBeVisible();
    await expect(remove).toBeEnabled();
    await expect(panel.getByText(TEAMS.en.current.replace("{masked}", MASKED))).toBeVisible();
    await page.unroute(`${API_URL}/teams`);

    await remove.click();
    await answer(page, TEAMS.en.clearTitle, enCommon.remove).click();
    await expect(page.getByText(TEAMS.en.cleared)).toBeVisible();
    await expect(panel.getByText(TEAMS.en.none)).toBeVisible();
    await expect(remove).toHaveCount(0);
    expect((await stored()).configured).toBe(false);
  });

  test("while it saves, nothing can be sent twice", async ({ browser }) => {
    const page = await open(browser, "/organisation");
    const panel = panelOf(page);
    const input = panel.getByLabel(TEAMS.en.webhook);
    await input.fill(HOOK);
    const calls = await held(page, "PUT", { json: { configured: true, webhook_masked: MASKED } });
    await panel.getByRole("button", { name: enCommon.save, exact: true }).dblclick();
    const saving = panel.getByRole("button", { name: enCommon.saving, exact: true });
    await expect(saving).toBeDisabled();
    await expect(saving.locator("svg.animate-spin")).toBeVisible();
    await expect(input).toBeDisabled();
    await saving.click({ force: true });
    // the form itself, as a key pressed at the wrong moment would
    await panel.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
    calls.go();
    await expect(page.getByText(TEAMS.en.saved)).toBeVisible();
    expect(calls.count).toBe(1);
  });

  test("a server error or a lost connection keeps what was typed", async ({ browser }) => {
    const page = await open(browser, "/organisation");
    const panel = panelOf(page);
    const input = panel.getByLabel(TEAMS.en.webhook);
    const save = panel.getByRole("button", { name: enCommon.save, exact: true });
    await input.fill(HOOK);
    let fail: "500" | "html" | "lost" = "500";
    let puts = 0;
    await page.route(`${API_URL}/teams`, (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      puts += 1;
      if (fail === "lost") return route.abort("connectionreset");
      if (fail === "html") return route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" });
      return route.fulfill({ status: 500, json: { detail: "The server fell over" } });
    });
    for (const kind of ["500", "html", "lost"] as const) {
      fail = kind;
      await save.click();
      // the toast of the one before is gone, so this one is its own
      await expect(page.getByText(enCommon.toast.error, { exact: true })).toBeVisible();
      if (kind === "500") await expect(page.getByText("The server fell over")).toBeVisible();
      await expect(page.getByText("Bad gateway")).toHaveCount(0);
      await expect(save).toBeEnabled();
      await expect(input).toHaveValue(HOOK);
      await expect(panel.getByText(TEAMS.en.none)).toBeVisible();
      await expect(page.getByText(enCommon.toast.error, { exact: true })).toHaveCount(0);
    }
    expect(puts, "a write is never repeated by itself").toBe(3);
    await page.unroute(`${API_URL}/teams`);
    await save.click();
    await expect(page.getByText(TEAMS.en.saved)).toBeVisible();
  });

  test("a setting that can't be loaded is told, and the rest of the page works", async ({ browser }) => {
    const page = await open(browser, "/login");
    await page.route(`${API_URL}/teams`, (route) => route.fulfill({ status: 500, json: { detail: "The server fell over" } }));
    await page.goto("/organisation");
    await expect(page.getByText("The server fell over")).toBeVisible();
    await expect(page.getByRole("region", { name: SLACK.title }).getByText(SLACK.none)).toBeVisible();
    // nothing to press on what isn't known, only asking again
    await expect(panelOf(page).getByRole("button")).toHaveText([enCommon.retry]);
  });

  test("a setting that can't be loaded isn't said to be loading for ever", async ({ browser }) => {
    const page = await open(browser, "/login");
    let down = true;
    let asked = 0;
    let go = () => {};
    const gate = new Promise<void>((resolve) => { go = resolve; });
    await page.route(`${API_URL}/teams`, async (route) => {
      if (down) return route.fulfill({ status: 500, json: { detail: "The server fell over" } });
      asked += 1;
      await gate;
      await route.fallback();
    });
    await page.goto("/organisation");
    const panel = panelOf(page);
    const again = panel.getByRole("button", { name: enCommon.retry, exact: true });
    await expect(page.getByText("The server fell over")).toBeVisible();
    await expect(panel.getByText(TEAMS.en.loadFailed)).toBeVisible();
    await expect(panel.getByText(enCommon.loading)).toHaveCount(0);
    await expect(panel.getByText(TEAMS.en.none)).toHaveCount(0); // not the same as "not set"

    // still down: the button comes back
    await again.click();
    await expect(again).toBeEnabled();
    await expect(panel.getByText(TEAMS.en.loadFailed)).toBeVisible();

    down = false;
    await again.click();
    await expect(again).toBeDisabled();
    await expect(again.locator("svg.animate-spin")).toBeVisible();
    go();
    await expect(panel.getByText(TEAMS.en.none)).toBeVisible();
    await expect(panel.getByText(TEAMS.en.loadFailed)).toHaveCount(0);
    await expect(again).toHaveCount(0);
    expect(asked).toBe(1);
  });

  test("someone who isn't an admin doesn't see it", async ({ browser }) => {
    await set();
    const page = await open(browser, "/login", { who: "viewer" });
    const asked: string[] = [];
    page.on("request", (r) => { if (r.url().startsWith(`${API_URL}/teams`)) asked.push(r.url()); });
    await page.goto("/organisation");
    await expect(page.getByRole("heading", { name: enCommon.accessDeniedTitle })).toBeVisible();
    await expect(panelOf(page)).toHaveCount(0);

    // and when the page does open for them, the panel itself stays away
    await page.evaluate(() => {
      const permissions = JSON.parse(localStorage.getItem("permissions") ?? "{}");
      localStorage.setItem("permissions", JSON.stringify({ ...permissions, "organisations:read": true }));
    });
    await page.reload();
    await expect(page.getByRole("heading", { name: enOrganisation.organisations, exact: true })).toBeVisible();
    await page.waitForLoadState("networkidle"); // whatever its panels ask for, they have asked
    await expect(panelOf(page)).toHaveCount(0);
    await expect(page.getByText(MASKED)).toHaveCount(0);
    expect(asked).toEqual([]);
    const them = await signedIn(VIEWER);
    expect((await them.get("/teams")).status()).toBe(403);
    await them.dispose();
  });

  test("in Arabic: right to left, all of it translated", async ({ browser }) => {
    const page = await open(browser, "/organisation", { lang: "ar" });
    const T = TEAMS.ar;
    const panel = panelOf(page, "ar");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(panel.getByText(T.none)).toBeVisible();
    await expect(panel.getByText(T.hint)).toBeVisible();
    await expect(panel.getByText(T.secretHint)).toBeVisible();
    expect(await panel.evaluate((el) => getComputedStyle(el).direction)).toBe("rtl");
    const input = panel.getByRole("textbox", { name: T.webhook });
    expect(await input.evaluate((el) => getComputedStyle(el).direction), "an address reads left to right").toBe("ltr");

    // the API's own answer is in Arabic too
    await input.fill("https://evil.example.com/x?sig=x");
    await panel.getByRole("button", { name: arCommon.save, exact: true }).click();
    const error = page.locator("p").filter({ hasText: /Teams/ }).filter({ hasText: /تطبيق/ }).filter({ hasNotText: T.secretHint });
    await expect(error.first()).toBeVisible();
    await expect(page.getByText(/That isn't a Teams/)).toHaveCount(0);

    await input.fill(HOOK);
    await panel.getByRole("button", { name: arCommon.save, exact: true }).click();
    await expect(page.getByText(T.saved)).toBeVisible();
    await expect(panel.getByText(T.current.replace("{masked}", MASKED))).toBeVisible();
    await expect(panel.getByRole("textbox", { name: T.replace })).toBeVisible();

    await page.route(`${API_URL}/teams/test`, (route) => route.fulfill({ json: { ok: false, error: "rejected" } }));
    await panel.getByRole("button", { name: T.test, exact: true }).click();
    await expect(page.getByText(T.testRejected)).toBeVisible();
    // no sentence of the English panel anywhere in it
    const shown = await panel.innerText();
    for (const words of Object.values(TEAMS.en)) expect(shown).not.toContain(words.replace("{masked}", MASKED));

    await panel.getByRole("button", { name: arCommon.remove, exact: true }).click();
    await expect(page.getByText(T.clearBody)).toBeVisible();
    await answer(page, T.clearTitle, arCommon.remove).click();
    await expect(page.getByText(T.cleared)).toBeVisible();
    await expect(panel.getByText(T.none)).toBeVisible();
  });

  for (const lang of ["en", "ar"] as const) {
    test(`on a phone it fits the screen (${lang})`, async ({ browser }) => {
      await set();
      const page = await open(browser, "/organisation", { lang, phone: true });
      const panel = panelOf(page, lang);
      await panel.scrollIntoViewIfNeeded();
      await expect(panel.getByText(TEAMS[lang].current.replace("{masked}", MASKED))).toBeVisible();
      await panel.getByRole("textbox").fill(HOOK); // longer than the screen
      await expectNoSidewaysScroll(page, `the organisation page (${lang})`);
      for (const name of [COMMON[lang].save, TEAMS[lang].test, COMMON[lang].remove]) {
        const box = await panel.getByRole("button", { name, exact: true }).boundingBox();
        expect(box!.x, name).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, name).toBeLessThanOrEqual(390);
      }
    });
  }

  test("Slack's panel keeps to itself", async ({ browser }) => {
    const page = await open(browser, "/organisation");
    const slack = page.getByRole("region", { name: SLACK.title, exact: true });
    const teams = panelOf(page);
    await expect(slack.getByText(SLACK.none)).toBeVisible();
    // saving Teams, and while it saves: Slack's is untouched
    await teams.getByLabel(TEAMS.en.webhook).fill(HOOK);
    await expect(slack.getByRole("textbox")).toHaveValue("");
    await expect(slack.getByRole("button", { name: enCommon.save, exact: true })).toBeDisabled();
    await teams.getByRole("button", { name: enCommon.save, exact: true }).click();
    await expect(page.getByText(TEAMS.en.saved)).toBeVisible();
    await expect(slack.getByText(SLACK.none)).toBeVisible();
    expect((await ok(await A.get("/slack", AGAIN))).configured).toBe(false);

    await slack.getByRole("textbox").fill(`https://hooks.slack.com/services/T0E36/B0E36/${run}hook`);
    await slack.getByRole("button", { name: enCommon.save, exact: true }).click();
    await expect(page.getByText(SLACK.saved)).toBeVisible();
    await teams.getByRole("button", { name: enCommon.remove, exact: true }).click();
    await answer(page, TEAMS.en.clearTitle, enCommon.remove).click();
    await expect(page.getByText(TEAMS.en.cleared)).toBeVisible();
    await expect(slack.getByText(SLACK.current.replace("{masked}", "••••hook"))).toBeVisible();
    expect((await ok(await A.get("/slack", AGAIN))).configured).toBe(true);
    await ok(await A.delete("/slack", AGAIN));
  });
});

// --- what a workflow tells people ----------------------------------------------------------

const STEP = "Manager approval";
const FORM = "Annual leave";
const DUE = "2027-01-07 16:45";
const TASK = "/tasks/123456789"; // its screen comes with E3.7: only the link is looked at

type Said = { template: string; link: string | null; en: [string, string]; ar: [string, string] };
// newest last; the bell shows the last 8
const REASON = "Too many people are away that week";
const MESSAGES: Said[] = [
  {
    // the sender alone gets it with the approver's reason (B2)
    template: "workflow.rejected_because", link: "/submissions/mine",
    en: [`Not approved: ${FORM}`, `The response to ${FORM} was not approved. Reason: ${REASON}`],
    ar: [`لم تتم الموافقة: ${FORM}`, `لم تتم الموافقة على الرد على ${FORM}. السبب: ${REASON}`],
  },
  // E4.1: a form to fill in as a step, and a run that stopped
  {
    template: "workflow.form", link: TASK,
    en: [`Form to fill in: ${STEP}`, `A response to ${FORM} needs another form to be filled in.`],
    ar: [`نموذج مطلوب تعبئته: ${STEP}`, `هناك رد على ${FORM} يحتاج إلى تعبئة نموذج آخر.`],
  },
  {
    template: "workflow.form_due", link: TASK,
    en: [`Form to fill in: ${STEP}`, `A response to ${FORM} needs another form to be filled in. It is due by ${DUE}.`],
    ar: [`نموذج مطلوب تعبئته: ${STEP}`, `هناك رد على ${FORM} يحتاج إلى تعبئة نموذج آخر. آخر موعد لإرساله: ${DUE}.`],
  },
  {
    template: "workflow.stopped", link: "/workflow/runs",
    en: ["Workflow stopped: Leave", `A run stopped at the step "${STEP}" and needs somebody to look at it. A rule of the step couldn't be worked out.`],
    ar: ["توقف سير العمل: Leave", `توقفت إحدى مرات تشغيل سير العمل عند الخطوة "${STEP}" وتحتاج إلى من يراجعها. تعذّر حساب إحدى قواعد الخطوة.`],
  },
  {
    template: "workflow.approval", link: TASK,
    en: [`Approval needed: ${STEP}`, `A response to ${FORM} is waiting for a decision.`],
    ar: [`موافقة مطلوبة: ${STEP}`, `هناك رد على ${FORM} بانتظار القرار.`],
  },
  {
    template: "workflow.task", link: TASK,
    en: [`New task: ${STEP}`, `A response to ${FORM} needs this to be done.`],
    ar: [`مهمة جديدة: ${STEP}`, `هناك مهمة مطلوبة بخصوص رد على ${FORM}.`],
  },
  {
    template: "workflow.task_due", link: TASK,
    en: [`New task: ${STEP}`, `A response to ${FORM} needs this to be done. It is due by ${DUE}.`],
    ar: [`مهمة جديدة: ${STEP}`, `هناك مهمة مطلوبة بخصوص رد على ${FORM}. آخر موعد لإنجازها: ${DUE}.`],
  },
  {
    template: "workflow.returned", link: TASK,
    en: [`Changes needed: ${FORM}`, `The response to ${FORM} was sent back and needs changes. Open it to see why, change it and send it again.`],
    ar: [`مطلوب تعديل: ${FORM}`, `أُعيد الرد على ${FORM} لأنه يحتاج إلى تعديل. افتحه لمعرفة السبب، ثم عدّله وأرسله من جديد.`],
  },
  {
    template: "workflow.overdue", link: TASK,
    en: [`Overdue: ${STEP}`, `This step for a response to ${FORM} was due by ${DUE} and is not done yet.`],
    ar: [`متأخرة: ${STEP}`, `كان آخر موعد لهذه الخطوة الخاصة برد على ${FORM} هو ${DUE} ولم تُنجز بعد.`],
  },
  {
    template: "workflow.escalated_to_you", link: TASK,
    en: [`Escalated to you: ${STEP}`, `This step for a response to ${FORM} was due by ${DUE} and was not done in time, so it is yours now.`],
    ar: [`أُحيلت إليك: ${STEP}`, `كان آخر موعد لهذه الخطوة الخاصة برد على ${FORM} هو ${DUE} ولم تُنجز في وقتها، لذلك أُسندت إليك.`],
  },
  {
    template: "workflow.rejected", link: "/submissions/mine",
    en: [`Not approved: ${FORM}`, `The response to ${FORM} was not approved.`],
    ar: [`لم تتم الموافقة: ${FORM}`, `لم تتم الموافقة على الرد على ${FORM}.`],
  },
  {
    template: "workflow.approved", link: "/submissions/mine",
    en: [`Approved: ${FORM}`, `The response to ${FORM} was approved.`],
    ar: [`تمت الموافقة: ${FORM}`, `تمت الموافقة على الرد على ${FORM}.`],
  },
  {
    template: "workflow.reminder", link: TASK,
    en: [`Reminder: ${STEP}`, `A response to ${FORM} is still waiting for this step. It is due by ${DUE}.`],
    ar: [`تذكير: ${STEP}`, `ما زال هناك رد على ${FORM} بانتظار هذه الخطوة. آخر موعد: ${DUE}.`],
  },
  {
    // to those who should know of it: the task isn't theirs, so no link
    template: "workflow.escalated", link: null,
    en: [`Escalation: ${STEP} is overdue`, `This step for a response to ${FORM} was due by ${DUE} and is not done yet. Please follow it up.`],
    ar: [`تصعيد: تأخرت الخطوة ${STEP}`, `كان آخر موعد لهذه الخطوة الخاصة برد على ${FORM} هو ${DUE} ولم تُنجز بعد. يرجى متابعتها.`],
  },
  {
    template: "workflow.approval_due", link: TASK,
    en: [`Approval needed: ${STEP}`, `A response to ${FORM} is waiting for a decision. It is due by ${DUE}.`],
    ar: [`موافقة مطلوبة: ${STEP}`, `هناك رد على ${FORM} بانتظار القرار. آخر موعد للبتّ فيه: ${DUE}.`],
  },
];

/** Writes them to the admin's bell as the engine does, and says which
 *  workflow templates there are. */
function tell(rows: { template: string; link: string | null; params: object }[]): string[] {
  const python = process.env.E2E_API_PYTHON ?? (process.platform === "win32" ? "venv\\Scripts\\python.exe" : "venv/bin/python");
  const code = `
import json, sys
import models
from common.db_scope import organisation_scope
from db import system_session
from modules.notifications import service, templates
organisation, employee = int(sys.argv[1]), int(sys.argv[2])
with system_session() as db, organisation_scope(db, organisation):
    for row in json.load(sys.stdin):
        made, _ = service.notify(db, organisation_id=organisation, recipient_ids=[employee], channels=["in_app"], **row)
        assert len(made) == 1
        db.flush()  # one after the other, so their order is known
    db.commit()
print(json.dumps(sorted(name for name in templates.TEMPLATES if name.startswith("workflow."))))
`;
  const out = execFileSync(python, ["-c", code, String(fx.A.org_id), String(fx.A.employee_id)], {
    cwd: path.resolve(__dirname, "../../cx-api"), encoding: "utf8", timeout: 120_000, input: JSON.stringify(rows),
    env: { ...process.env, PYTHONUTF8: "1" },
  });
  return JSON.parse(out.trim().split(/\r?\n/).pop() ?? "[]") as string[];
}

test.describe("what a workflow tells people", () => {
  const WORDS = {
    en: { title: "Notifications", unread: "Notifications, 16 unread" },
    ar: { title: "الإشعارات", unread: null },
  };
  const MARKUP = `<img src=x onerror="document.title='run'"> <b>bold</b>`;

  test.beforeAll(async () => {
    const params = { step: STEP, form: FORM, due: DUE, reason: REASON, workflow: "Leave", run_error: "rule_failed" };
    const known = tell([
      { template: "workflow.approval", link: TASK, params: { ...params, step: MARKUP, form: "Another form" } },
      ...MESSAGES.map(({ template, link }) => ({ template, link, params })),
    ]);
    expect(MESSAGES.map((m) => m.template).sort(), "every workflow message there is").toEqual(known);
  });
  test.beforeEach(async () => {
    const page = await ok(await A.get("/notifications?limit=50", AGAIN));
    for (const n of (page.items as { id: number; read_at: string | null }[]).filter((n) => n.read_at)) {
      await ok(await A.post(`/notifications/${n.id}/unread`, AGAIN));
    }
  });

  for (const lang of ["en", "ar"] as const) {
    test(`the notifications page has each with its title, text and link (${lang})`, async ({ browser }) => {
      const page = await open(browser, "/notifications", { lang });
      await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
      for (const said of MESSAGES) {
        const [title, body] = said[lang];
        const row = page.locator("li").filter({ has: page.getByText(body, { exact: true }) });
        await expect(row, said.template).toHaveCount(1);
        await expect(row.getByText(title, { exact: true }), said.template).toBeVisible();
        const link = row.getByRole("link", { name: title, exact: true });
        if (said.link) await expect(link, said.template).toHaveAttribute("href", said.link);
        else await expect(row.getByRole("link"), said.template).toHaveCount(0);
      }
      // a step named with markup is only words
      await expect(page.getByText(MARKUP).first()).toBeVisible();
      await expect(page.locator('img[src="x"]')).toHaveCount(0);
      expect(await page.title()).not.toBe("run");
      // nothing was left unfilled
      expect(await page.locator("main, body").first().innerText()).not.toMatch(/\{(step|form|due)\}|workflow\./);
    });

    test(`the bell shows the newest, and one without a link stays open (${lang})`, async ({ browser }) => {
      const page = await open(browser, "/organisation", { lang });
      const bell = page.getByTestId("notification-bell");
      if (WORDS[lang].unread) await expect(bell).toHaveAccessibleName(WORDS[lang].unread);
      await bell.click();
      const panel = page.getByRole("dialog", { name: WORDS[lang].title });
      for (const said of MESSAGES.slice(-8)) {
        const item = panel.getByRole("button").filter({ has: page.getByText(said[lang][1], { exact: true }) });
        await expect(item, said.template).toHaveCount(1);
        await expect(item.getByText(said[lang][0], { exact: true }), said.template).toBeVisible();
      }
      const press = async (template: string) => {
        const said = MESSAGES.find((m) => m.template === template)!;
        const read = page.waitForResponse((r) => r.url().endsWith("/read") && r.request().method() === "POST");
        await panel.getByRole("button").filter({ has: page.getByText(said[lang][1], { exact: true }) }).click();
        expect((await read).status()).toBe(200);
      };
      await press("workflow.escalated");
      await expect(panel).toBeVisible();
      expect(new URL(page.url()).pathname).toBe("/organisation");
      await press("workflow.approved");
      await page.waitForURL("**/submissions/mine");
      await expect(panel).toHaveCount(0);
      await bell.click();
      await press("workflow.reminder");
      await page.waitForURL(`**${TASK}`);
    });
  }

  test("on a phone, in Arabic, the list and the bell fit the screen", async ({ browser }) => {
    const page = await open(browser, "/notifications", { lang: "ar", phone: true });
    await expect(page.getByText(MESSAGES[0].ar[1], { exact: true })).toBeVisible();
    await expectNoSidewaysScroll(page, "the notifications page");
    await page.getByTestId("notification-bell").click();
    const box = await page.getByRole("dialog", { name: WORDS.ar.title }).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  });
});

// --- the audit log ----------------------------------------------------------------------------

test.describe("the audit log", () => {
  const LABELS = {
    "organisation.calendar_changed": { en: "Business calendar changed", ar: "تغيير تقويم العمل" },
    "organisation.teams_changed": { en: "Teams webhook changed", ar: "تغيير webhook الخاص بـ Teams" },
    "workflow.deadline_reminded": { en: "Workflow deadline reminder sent", ar: "أُرسل تذكير بموعد خطوة في سير العمل" },
    "workflow.deadline_passed": { en: "Workflow deadline passed", ar: "انقضى موعد خطوة في سير العمل" },
  } as const;
  const HOLIDAY = `Secret holiday ${run}`;

  test.beforeAll(async () => {
    await ok(await A.put("/business-calendar", {
      ...AGAIN,
      data: { timezone: "Asia/Dubai", weekend_days: [6, 7], work_start: "08:00", work_end: "16:00", holidays: [{ date: "2027-01-07", name: HOLIDAY }] },
    }));
    await ok(await A.put("/teams", { data: { webhook_url: HOOK } }));
    await ok(await A.delete("/teams"));
  });

  for (const lang of ["en", "ar"] as const) {
    test(`names the new events (${lang})`, async ({ browser }) => {
      const page = await open(browser, "/login", { lang });
      // The two of a deadline need a workflow and its job (see
      // e2e/workflow-deadlines-curl.sh): added to the API's own answer here
      await page.route(`${API_URL}/audit/events**`, async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        const entry = (id: number, action: string) => ({
          id, occurred_at: new Date().toISOString(), organisation_id: fx.A.org_id, severity: "info", action, action_label: action,
          entity_type: "workflow_instance", entity_id: 1, actor_id: null, ip: null, correlation_id: null, changes: [], data: { node: "ask" },
        });
        body.items.unshift(entry(-1, "workflow.deadline_reminded"), entry(-2, "workflow.deadline_passed"));
        await route.fulfill({ response, json: body });
      });
      await page.goto("/audit");
      const rows = page.locator("tbody tr");
      for (const [action, label] of Object.entries(LABELS)) {
        await expect(rows.getByText(label[lang], { exact: true }).first(), action).toBeVisible();
      }
      // and never by the name in the code, nor in the other language
      const other = lang === "en" ? "ar" : "en";
      const text = await page.locator("table").innerText();
      for (const [action, label] of Object.entries(LABELS)) {
        expect(text).not.toContain(action);
        expect(text).not.toContain(label[other]);
      }
      // the filter offers them too, from the API's own list of events
      const event = page.locator("label")
        .filter({ has: page.getByText((lang === "en" ? enAudit : arAudit).event, { exact: true }) }).locator("select");
      for (const [action, label] of Object.entries(LABELS)) {
        await expect(event.locator(`option[value="${action}"]`)).toHaveText(label[lang]);
      }

      // what changed, without the holidays' names or the webhook
      await rows.filter({ hasText: LABELS["organisation.calendar_changed"][lang] }).first().click();
      await expect(page.getByText("Asia/Dubai", { exact: true })).toBeVisible();
      await rows.filter({ hasText: LABELS["organisation.teams_changed"][lang] }).first().click();
      const opened = await page.locator("table").innerText();
      expect(opened).not.toContain(HOLIDAY);
      expect(opened).not.toContain(SIGNATURE);
    });
  }
});
