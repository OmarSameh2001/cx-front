import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { API_URL, PASSWORD, USERS } from "./users";

// Signing in with Google and Microsoft (E1.11) through the real pages, the
// real API and e2e/mock-oidc.mjs standing in for the providers. The API
// must be configured for the mock (playwright.config.ts does this when it
// starts the API; a reused API needs the same SSO_* settings).
test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  const res = await request.get(`${API_URL}/auth/sso/providers`);
  const names = ((await res.json()).providers as { name: string }[]).map((p) => p.name);
  test.skip(!names.includes("google") || !names.includes("microsoft"), "the API isn't set up for the mock providers");
});

// fills in the mock provider's sign-in page
async function signInAtProvider(page: Page, email: string, opts: { verified?: boolean; account?: "personal" | "work" | "work_verified" } = {}) {
  await page.waitForURL(/localhost:9400\/(google|microsoft)\/authorize/);
  await page.getByLabel("Email", { exact: true }).fill(email);
  const verified = page.getByLabel("Email verified");
  if (await verified.count()) await verified.setChecked(opts.verified ?? true);
  if (opts.account) await page.getByLabel("Account type").selectOption(opts.account);
  await page.getByRole("button", { name: "Continue" }).click();
}

// removes this browser's linked accounts (signed in as their owner)
async function unlinkAll(request: APIRequestContext) {
  const res = await request.get(`${API_URL}/auth/sso/identities`);
  if (!res.ok()) return;
  for (const identity of (await res.json()) as { id: number }[]) {
    await request.delete(`${API_URL}/auth/sso/identities/${identity.id}`);
  }
}

test("the login page offers Google and Microsoft, and no Apple", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue with Microsoft" })).toBeVisible();
  await expect(page.getByText("Apple")).toHaveCount(0);
});

test("a verified Google account signs in and lands where it was going", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await signInAtProvider(page, USERS.orgAdmin.email);

  // back through /sso/complete to the home page, signed in
  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByRole("button", { name: "Logout" })).toBeVisible();
  const user = await page.evaluate(() => JSON.parse(localStorage.getItem("user") ?? "{}"));
  expect(user.email).toBe(USERS.orgAdmin.email);

  // the account is now linked, shown on the profile
  await page.goto("/profile");
  const google = page.locator('[data-provider="google"]');
  await expect(google).toContainText(`Linked as ${USERS.orgAdmin.email}`);

  await unlinkAll(page.request);
});

test("an address with no account gets the same answer as any refusal", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await signInAtProvider(page, `nobody-${Date.now()}@acme.com`);
  await page.waitForURL((url) => url.pathname === "/login");
  await expect(page.locator('p[role="alert"]')).toHaveText(/couldn't sign you in with that account/);
  await expect(page.getByRole("button", { name: "Logout" })).toHaveCount(0);
});

test("an unverified Google address is refused", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await signInAtProvider(page, USERS.agent.email, { verified: false });
  await page.waitForURL((url) => url.pathname === "/login");
  await expect(page.locator('p[role="alert"]')).toHaveText(/couldn't sign you in with that account/);
});

test("a Microsoft work address nobody verified is refused (nOAuth)", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Continue with Microsoft" }).click();
  await signInAtProvider(page, USERS.agent.email, { account: "work" });
  await page.waitForURL((url) => url.pathname === "/login");
  await expect(page.locator('p[role="alert"]')).toHaveText(/couldn't sign you in with that account/);
});

test("cancelling at the provider says so", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Continue with Microsoft" }).click();
  await page.waitForURL(/localhost:9400/);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.waitForURL((url) => url.pathname === "/login");
  await expect(page.locator('p[role="alert"]')).toHaveText("Sign-in was cancelled.");
});

test("refusals are shown in Arabic too", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
  await page.goto("/login");
  await page.getByRole("link", { name: "المتابعة باستخدام Google" }).click();
  await signInAtProvider(page, `nobody-${Date.now()}@acme.com`);
  await page.waitForURL((url) => url.pathname === "/login");
  await expect(page.locator('p[role="alert"]')).toHaveText(/تعذّر تسجيل دخولك بهذا الحساب/);
});

test.describe("linking from the profile", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("needs the password, then links and removes a Microsoft work account", async ({ page }) => {
    await unlinkAll(page.request);
    await page.goto("/profile");
    const microsoft = page.locator('[data-provider="microsoft"]');
    await expect(microsoft).toContainText("Not linked");

    // a wrong password stops it here
    await microsoft.getByRole("button", { name: "Link" }).click();
    await microsoft.getByLabel("Password").fill("not-the-password");
    await microsoft.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("The password is incorrect")).toBeVisible();

    await microsoft.getByLabel("Password").fill(PASSWORD);
    await microsoft.getByRole("button", { name: "Continue" }).click();
    // the email needn't match: the password proved who it is
    await signInAtProvider(page, `contractor-${Date.now()}@example.test`, { account: "work" });
    await page.waitForURL((url) => url.pathname === "/profile");
    await expect(page.getByText("Your Microsoft account is linked")).toBeVisible();
    await expect(microsoft).toContainText("Linked as contractor-");

    await microsoft.getByRole("button", { name: "Remove" }).click();
    // confirm in the toast that asks
    await page
      .locator("div.flex-col", { has: page.getByText("Remove Microsoft sign-in?") })
      .getByRole("button", { name: "Remove" })
      .click();
    await expect(page.getByText("Microsoft sign-in removed.")).toBeVisible();
    await expect(microsoft).toContainText("Not linked");
  });

  test("organisation admins see the sign-in settings", async ({ page }) => {
    await page.goto("/organisation");
    const panel = page.getByRole("region", { name: "Sign-in settings" });
    await expect(panel).toBeVisible();
    await expect(panel.getByLabel("Allow sign-in with Google")).toBeChecked();
    await expect(panel.getByLabel("Allow sign-in with Microsoft")).toBeChecked();
  });
});

test.describe("agents", () => {
  test.use({ storageState: USERS.agent.storage });

  test("don't see the organisation's sign-in settings", async ({ page }) => {
    const res = await page.request.get(`${API_URL}/auth/sso/settings`);
    expect(res.status()).toBe(403);
  });
});
