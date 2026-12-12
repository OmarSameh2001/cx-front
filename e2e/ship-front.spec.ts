import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

import { API_URL, PASSWORD, USERS, uniqueName } from "./users";

// Ship review, front end: markup in author/customer text stays text, public
// pages never carry a staff session, a dead API gives a message (not a blank
// or looping page), unsent answers survive a reload, and logging out leaves
// nothing behind. Needs cx-api on the seeded database.
// The custom-domain rule (proxy.ts, APP_HOSTS) is not covered here: it needs
// the server started with APP_HOSTS set, which this run does not do.

test.describe.configure({ mode: "serial" });

const PAYLOAD = `<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>`;
const name = `${uniqueName()} ${PAYLOAD}`;
const questionText = `Q ${PAYLOAD}`;

let admin: APIRequestContext;
let form: { id: number; public_token: string; fieldId: number };

test.beforeAll(async () => {
  admin = await request.newContext({ baseURL: API_URL, storageState: USERS.orgAdmin.storage });
  const res = await admin.post("/forms", {
    data: {
      name,
      description: PAYLOAD,
      type: "questionnaire",
      submitter_type: ["customer"],
      fields: [{ question: questionText, help_text: PAYLOAD, type: "text", order: 0 }],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const created = await res.json();
  expect((await admin.post(`/forms/${created.id}/activate`)).status()).toBe(200);
  const detail = await (await admin.get(`/forms/${created.id}`)).json();
  form = { id: created.id, public_token: created.public_token, fieldId: detail.fields[0].id };
});

test.afterAll(async () => {
  if (form) {
    await admin.post(`/forms/${form.id}/deactivate`);
    await admin.delete(`/forms/${form.id}/public-token`);
    await admin.patch(`/forms/${form.id}`, { data: { is_archived: true } });
  }
  await admin.dispose();
});

async function noInjectedMarkup(page: Page) {
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  // an <img src=x> from the payload would be a broken image in the page body
  await expect(page.locator('main img[src="x"], body img[src="x"]')).toHaveCount(0);
}

test.describe("markup in text", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("a public form shows titles, descriptions and questions as plain text", async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const dialogs: string[] = [];
    page.on("dialog", (d) => { dialogs.push(d.message()); void d.dismiss(); });
    await page.goto(`/public/form/${form.public_token}`);
    await expect(page.getByText(questionText, { exact: false }).first()).toBeVisible();
    await expect(page.getByText(PAYLOAD, { exact: false }).first()).toBeVisible();
    await noInjectedMarkup(page);
    expect(dialogs).toEqual([]);
    await ctx.close();
  });

  test("a customer's name and answer with markup stay text in the staff views", async ({ browser, page }) => {
    const ctx = await browser.newContext();
    const visitor = await ctx.newPage();
    const submit = visitor.waitForResponse((r) => r.url().endsWith("/submit"));
    await visitor.goto(`/public/form/${form.public_token}`);
    await visitor.getByLabel("Email").fill(`ship-front-${Date.now()}@example.com`);
    await visitor.getByLabel("First name").fill(PAYLOAD);
    await visitor.getByLabel("Last name").fill("Tester");
    await visitor.locator(`#question-${form.fieldId} input, #question-${form.fieldId} textarea`).first().fill(PAYLOAD);
    await visitor.getByRole("button", { name: "Submit" }).click();
    expect((await submit).status()).toBe(201);
    await ctx.close();

    const dialogs: string[] = [];
    page.on("dialog", (d) => { dialogs.push(d.message()); void d.dismiss(); });
    for (const path of [`/form/${form.id}`, `/form/${form.id}/submissions`, `/form/${form.id}/results`, "/form", "/customers"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await noInjectedMarkup(page);
    }
    expect(dialogs).toEqual([]);
  });
});

test.describe("public pages and the staff session", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("a signed-in browser opening a public link sends no cookies and no auth calls", async ({ page }) => {
    const seen: { url: string; cookie: string | undefined }[] = [];
    page.on("request", async (req) => {
      if (!req.url().startsWith(API_URL)) return;
      seen.push({ url: req.url(), cookie: (await req.allHeaders())["cookie"] });
    });
    await page.goto(`/public/form/${form.public_token}`);
    await expect(page.getByText(questionText, { exact: false }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    const publicCalls = seen.filter((s) => s.url.includes("/public/"));
    expect(publicCalls.length).toBeGreaterThan(0);
    for (const c of publicCalls) expect(c.cookie, c.url).toBeUndefined();
    expect(seen.filter((s) => /\/auth\//.test(s.url)).map((s) => s.url)).toEqual([]);
    // and no staff chrome around a respondent
    await expect(page.getByRole("button", { name: "Logout" })).toHaveCount(0);
  });
});

test.describe("a failing API", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  for (const status of [404, 429, 500]) {
    test(`public form: ${status} ends in a message, not endless loading`, async ({ browser }) => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      let calls = 0;
      await page.route(/\/public\/forms\/[^/]+(\?.*)?$/, (route) => {
        calls += 1;
        return route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ detail: "nope" }) });
      });
      await page.goto(`/public/form/${form.public_token}`);
      await expect(page.getByText("nope")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/^Loading/)).toHaveCount(0);
      // no retry storm (GET retries are 3 attempts at most for 429/500)
      expect(calls).toBeLessThanOrEqual(3);
      await ctx.close();
    });
  }

  for (const status of [403, 500]) {
    test(`staff list: ${status} leaves the page standing`, async ({ page }) => {
      let calls = 0;
      await page.route(/:8000\/forms(\?.*)?$/, (route) => {
        calls += 1;
        return route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ detail: "refused" }) });
      });
      await page.goto("/form");
      await page.waitForTimeout(3000);
      await expect(page.getByRole("button", { name: "Logout" }).first()).toBeVisible();
      expect((await page.locator("main, body").first().innerText()).trim().length).toBeGreaterThan(0);
      await expect(page.getByText(/^Loading/)).toHaveCount(0);
      expect(calls).toBeLessThanOrEqual(6);
    });
  }

  test("an expired session refreshes once, then goes to sign in without looping", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: USERS.agent.storage });
    const page = await ctx.newPage();
    let refreshes = 0;
    await page.route(/:8000\/auth\/refresh$/, (route) => {
      refreshes += 1;
      return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ detail: "expired" }) });
    });
    await page.route(/:8000\/(forms|submissions|assignments)[^/]*$/, (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ detail: "expired" }) }),
    );
    await page.goto("/form");
    await page.waitForURL((u) => u.pathname === "/login", { timeout: 30_000 });
    await page.waitForTimeout(2000);
    expect(refreshes).toBeLessThanOrEqual(4);
    expect(await page.evaluate(() => localStorage.getItem("user"))).toBeNull();
    expect(new URL(page.url()).pathname).toBe("/login");
    await ctx.close();
  });
});

test.describe("what a respondent already typed", () => {
  test("survives a reload of the public form", async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`/public/form/${form.public_token}`);
    await page.getByLabel("First name").fill("Halfway");
    const answer = page.locator(`#question-${form.fieldId} input, #question-${form.fieldId} textarea`).first();
    await answer.fill("still here");
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByLabel("First name")).toHaveValue("Halfway");
    await expect(page.locator(`#question-${form.fieldId} input, #question-${form.fieldId} textarea`).first()).toHaveValue("still here");
    await ctx.close();
  });
});

test.describe("ending links", () => {
  test("a javascript: redirect from the API is never offered as a link", async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const dialogs: string[] = [];
    page.on("dialog", (d) => { dialogs.push(d.message()); void d.dismiss(); });
    await page.route(/\/public\/forms\/[^/]+\/submit$/, (route) =>
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          submission_id: 1,
          ending: { id: 1, title: "Done", message: "ok", redirect_url: "javascript:window.__xss=1" },
        }),
      }),
    );
    await page.goto(`/public/form/${form.public_token}`);
    await page.getByLabel("Email").fill("ship-front-redirect@example.com");
    await page.getByLabel("First name").fill("A");
    await page.getByLabel("Last name").fill("B");
    await page.locator(`#question-${form.fieldId} input, #question-${form.fieldId} textarea`).first().fill("x");
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByRole("heading", { name: "Done" })).toBeVisible();
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
    await page.waitForTimeout(6500);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect(dialogs).toEqual([]);
    await ctx.close();
  });
});

test("logging out leaves nothing of the user in the browser and closes the pages", async ({ browser }) => {
  // its own sign-in: logging out the shared test session would end it for every test
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Email address").fill(USERS.agent.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Login" }).click();
  await page.waitForURL((u) => u.pathname === "/");
  expect(await page.evaluate(() => localStorage.getItem("user"))).not.toBeNull();

  await page.getByRole("button", { name: "Logout" }).first().click();
  const loggedOut = page.waitForResponse((r) => r.url().endsWith("/auth/logout"));
  await page
    .locator("div")
    .filter({ hasText: "You will need to sign in again" })
    .filter({ has: page.getByRole("button", { name: "Cancel" }) })
    .last()
    .getByRole("button", { name: "Logout" })
    .click();
  await loggedOut;

  const left = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }));
  expect(left.local.filter((k) => k === "user" || k === "permissions")).toEqual([]);
  expect(left.local.filter((k) => /submission|answers|draft/i.test(k))).toEqual([]);
  expect(left.session).toEqual([]);

  // the next person at this computer: cookies are gone, a staff page asks to sign in
  const cookies = await ctx.cookies();
  expect(cookies.filter((c) => /access|refresh|token/i.test(c.name) && c.value)).toEqual([]);
  await page.goto("/form");
  // ProtectedRoute sends a signed-out visitor to the home page, which offers Login
  await page.waitForURL((u) => u.pathname === "/", { timeout: 15_000 });
  await expect(page.getByRole("link", { name: "Login" }).first()).toBeVisible();
  await expect(page.getByText(questionText)).toHaveCount(0);
  await ctx.close();
});
