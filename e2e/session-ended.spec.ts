import { expect, test } from "@playwright/test";

import { PASSWORD, USERS } from "./users";

// When the server no longer knows the session (refresh token expired,
// revoked, or pushed out by sign-ins elsewhere), the app must not keep
// looking signed in: it forgets the saved user and goes to the sign-in page.

test.describe("a session that ended on the server", () => {
  test.use({ storageState: USERS.agent.storage });

  test("sends the browser to sign in and forgets the saved user", async ({ page, context }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Logout" })).toBeVisible();

    // the home page's own requests are done: they'd be refused too, and send
    // the browser away from here instead
    await page.waitForLoadState("networkidle");

    // what the API sees once the session is gone: no access or refresh token
    await context.clearCookies();
    const refused = page.waitForResponse((r) => r.url().endsWith("/auth/refresh"));
    await page.goto("/form");
    expect((await refused).status()).toBe(401);

    await page.waitForURL((url) => url.pathname === "/login");
    await expect(page.getByLabel("Email address")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("user"))).toBeNull();
    await expect(page.getByRole("button", { name: "Logout" })).toHaveCount(0);
  });
});

test("logging out asks first, shows it's working, and can be cancelled", async ({ browser }) => {
  // its own sign-in: logging out the shared test session would end it for every test
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Email address").fill(USERS.agent.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Login" }).click();
  await page.waitForURL((url) => url.pathname === "/");

  const sidebarLogout = page.getByRole("button", { name: "Logout" }).first();
  const confirm = () =>
    page.locator("div")
      .filter({ hasText: "You will need to sign in again" })
      .filter({ has: page.getByRole("button", { name: "Cancel" }) })
      .last();

  // cancelled: still signed in, nothing sent
  await sidebarLogout.click();
  await confirm().getByRole("button", { name: "Cancel" }).click();
  await expect(confirm()).toHaveCount(0);
  await expect(sidebarLogout).toBeVisible();

  // confirmed: the session ends on the server and the app shows signed out
  await sidebarLogout.click();
  const loggedOut = page.waitForResponse((r) => r.url().endsWith("/auth/logout"));
  await confirm().getByRole("button", { name: "Logout" }).click();
  expect((await loggedOut).status()).toBe(200);
  await expect(page.getByRole("button", { name: "Logout" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("user"))).toBeNull();
  await context.close();
});

test("a wrong password stays on the sign-in page with its message", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(USERS.agent.email);
  await page.getByLabel("Password").fill("not-the-password");

  const refreshes: string[] = [];
  page.on("request", (r) => { if (r.url().endsWith("/auth/refresh")) refreshes.push(r.url()); });
  const login = page.waitForResponse((r) => r.url().endsWith("/auth/employee/login"));
  await page.getByRole("button", { name: "Login" }).click();
  expect((await login).status()).toBe(401);

  await expect(page.getByRole("alert").filter({ hasText: "Invalid credentials. Please try again." }).first()).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/login");
  expect(refreshes, "a wrong password is not an expired session").toHaveLength(0);
});
