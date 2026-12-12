import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import {
  createIsolationFixture,
  removeIsolationFixture,
  signedIn,
  type IsoFixture,
} from "./isolation-fixture";
import { PASSWORD, USERS } from "./users";

// Subscriptions: an organisation whose subscription ended is read-only for its
// staff and closed to the public; its admins are warned before; a platform
// admin renews it from the organisation page.
// Uses its own two fixture organisations (tag "subui") and never touches Acme:
// platform@acme.com only edits the fixture's A through the API and the UI.
// Run `python scripts.py dev` first; restores A (no end date) at the end.

test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);

const TAG = "subui";
let fx: IsoFixture;
let platform: APIRequestContext;
let adminA: APIRequestContext;
let orgName = "";
let publicToken = "";

/** An ISO day (UTC) `n` days from today. */
function day(n: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function setEnd(end: string | null) {
  const res = await platform.patch(`/organisations/${fx.A.org_id}`, { data: { subscription_end: end } });
  expect(res.status(), `platform sets the end to ${end}`).toBe(200);
}

async function signInAs(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  const login = page.waitForResponse((r) => r.url().endsWith("/auth/employee/login"));
  await page.getByRole("button", { name: "Login" }).click();
  expect((await login).status()).toBe(200);
  await page.waitForURL((url) => url.pathname === "/");
}

function modal(page: Page, title: string) {
  return page.locator("div.fixed").filter({ has: page.getByRole("heading", { name: title }) });
}

/** The organisation's row in the table, paging on until it shows. */
async function findOrgRow(page: Page): Promise<Locator> {
  const row = page.locator("tbody tr").filter({ hasText: orgName });
  for (let i = 0; i < 30; i++) {
    if (await row.count()) return row;
    const next = page.getByRole("button", { name: /^next$/i });
    if (!(await next.count()) || (await next.first().isDisabled())) break;
    await next.first().click();
  }
  return row;
}

test.beforeAll(async () => {
  fx = createIsolationFixture(TAG);
  platform = await signedIn(USERS.platformAdmin.email);
  adminA = await signedIn(fx.A.email);
  orgName = (await (await platform.get(`/organisations/${fx.A.org_id}`)).json()).name;
  // a public form of A's, open to customers
  const made = await adminA.post("/forms", {
    data: {
      name: "Subscription spec form",
      type: "questionnaire",
      submitter_type: ["customer"],
      fields: [{ question: "How was it?", type: "text", order: 0 }],
    },
  });
  expect(made.status()).toBe(201);
  const form = await made.json();
  publicToken = form.public_token;
  // a new form is published as made: publishing again has nothing to publish
  expect(publicToken).toBeTruthy();
});

test.afterAll(async () => {
  try {
    await platform.patch(`/organisations/${fx.A.org_id}`, { data: { subscription_end: null } });
  } finally {
    await platform?.dispose();
    await adminA?.dispose();
    removeIsolationFixture(TAG);
  }
});

test("an organisation without an end date sees no banner", async ({ page }) => {
  await setEnd(null);
  await signInAs(page, fx.A.email);
  await page.goto("/organisation");
  await expect(page.getByTestId("subscription-panel")).toBeVisible();
  await expect(page.getByTestId("subscription-status")).toHaveText("No end date");
  await expect(page.getByTestId("subscription-expired-banner")).toHaveCount(0);
  await expect(page.getByTestId("subscription-ending-banner")).toHaveCount(0);
});

test("its admin is warned in the last 14 days, and not before", async ({ page }) => {
  await signInAs(page, fx.A.email);
  await setEnd(day(5));
  await page.goto("/organisation");
  const banner = page.getByTestId("subscription-ending-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("5 days left");

  await setEnd(day(40));
  await page.reload();
  await expect(page.getByTestId("subscription-panel")).toBeVisible();
  await expect(page.getByTestId("subscription-ending-banner")).toHaveCount(0);
});

test("an expired organisation is read-only: banner, refused write, closed public form", async ({ page, browser }) => {
  await signInAs(page, fx.A.email);
  await setEnd(day(-1));
  await page.goto("/organisation");

  const banner = page.getByTestId("subscription-expired-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("read-only");
  await expect(banner).toContainText("ended on");

  // reading still works
  const row = await findOrgRow(page);
  await expect(row).toHaveCount(1);
  await expect(page.getByTestId("subscription-status")).toHaveText("Ended");

  // a write is refused, and the person is told why
  await row.getByTitle("Edit").click();
  const form = modal(page, "Edit Organisation");
  await form.locator("label", { hasText: /^Name \*/ }).locator("xpath=following-sibling::input").fill(`${orgName} renamed`);
  const save = page.waitForResponse((r) => r.url().endsWith(`/organisations/${fx.A.org_id}`) && r.request().method() === "PATCH");
  await form.getByRole("button", { name: "Save" }).click();
  const res = await save;
  expect(res.status()).toBe(403);
  expect((await res.json()).error).toBe("organisations.subscription_expired");
  await expect(page.getByText(/subscription ended on/i).first()).toBeVisible();

  // nothing changed
  const after = await (await adminA.get(`/organisations/${fx.A.org_id}`)).json();
  expect(after.name).toBe(orgName);

  // its public form takes no responses; respondents aren't told why
  const anon = await browser.newContext();
  const pub = await anon.newPage();
  await pub.goto(`/public/form/${publicToken}`);
  await expect(pub.getByText("This form isn't available")).toBeVisible();
  await expect(pub.getByText(/subscription|billing/i)).toHaveCount(0);
  await anon.close();
});

test("a platform admin extends it from the organisation page", async ({ browser }) => {
  const adminCtx = await browser.newContext({ storageState: USERS.platformAdmin.storage });
  const page = await adminCtx.newPage();
  await page.goto("/organisation");
  const row = await findOrgRow(page);
  await expect(row).toHaveCount(1);
  await row.getByTitle("Edit").click();
  const form = modal(page, "Edit Organisation");
  await expect(form.locator("input[type=date]")).toBeEnabled();
  await expect(form.locator("input[type=date]")).toHaveValue(day(-1));
  const end = day(30);
  await form.locator("input[type=date]").fill(end);
  const save = page.waitForResponse((r) => r.url().endsWith(`/organisations/${fx.A.org_id}`) && r.request().method() === "PATCH");
  await form.getByRole("button", { name: "Save" }).click();
  expect((await save).status()).toBe(200);
  await expect(page.getByText("Organisation updated.")).toBeVisible();
  await adminCtx.close();

  const read = await (await adminA.get(`/organisations/${fx.A.org_id}`)).json();
  expect(read.subscription_end).toBe(end);
  expect(read.subscription.expired).toBe(false);

  // the staff can write again, and the public form is open
  const staff = await browser.newContext();
  const staffPage = await staff.newPage();
  await signInAs(staffPage, fx.A.email);
  await staffPage.goto("/organisation");
  await expect(staffPage.getByTestId("subscription-panel")).toBeVisible();
  await expect(staffPage.getByTestId("subscription-expired-banner")).toHaveCount(0);
  await staff.close();
  const open = await browser.newContext();
  const pub = await open.newPage();
  await pub.goto(`/public/form/${publicToken}`);
  await expect(pub.getByText("How was it?")).toBeVisible();
  await open.close();
});

test("an organisation admin cannot change the date; it is disabled for them", async ({ page }) => {
  await signInAs(page, fx.A.email);
  await page.goto("/organisation");
  const row = await findOrgRow(page);
  await row.getByTitle("Edit").click();
  const form = modal(page, "Edit Organisation");
  await expect(form.locator("input[type=date]")).toBeDisabled();
  await expect(form.getByText("Only a platform administrator can change this.")).toBeVisible();
  await expect(form.getByText("Subscription plan", { exact: true })).toHaveCount(0);
});
