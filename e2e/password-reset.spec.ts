import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

import enAuth from "../messages/en/auth.json";
import enEmployees from "../messages/en/employees.json";
import enProfile from "../messages/en/profile.json";
import enTable from "../messages/en/table.json";
import { createIsolationFixture, removeIsolationFixture, signedIn, type IsoFixture } from "./isolation-fixture";
import { API_URL, PASSWORD } from "./users";

// Forgotten and changed passwords through the real pages: "Forgot password?"
// on the sign-in page, the emailed link, the new password, the old link dying,
// the profile's "Password" section (other devices are signed out) and the
// admin's "Send password reset link" on the employee edit screen.
// The emailed link is read the way a test can without an inbox: the newest
// queued delivery (`python scripts.py password-reset:link EMAIL`). The API
// side (limits, isolation, sessions) is in e2e/password-reset-curl.sh.

test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);
test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });

const TAG = "pwui";
const run = Date.now();
const EMAIL = `pwui-${run}@example.com`;
const FIRST_PW = "Initial-pw-1";
const SECOND_PW = `Reset-pw-${run}`;
const THIRD_PW = `Changed-pw-${run}`;

const API_DIR = path.resolve(__dirname, "../../cx-api");
const PYTHON =
  process.env.E2E_API_PYTHON ??
  (process.platform === "win32" ? "venv\\Scripts\\python.exe" : "venv/bin/python");

let fx: IsoFixture;
let admin: APIRequestContext;
let employeeId: number;

/** The newest emailed reset link for EMAIL, or "" if none is queued. */
function latestLink(email: string): string {
  try {
    const out = execFileSync(PYTHON, ["scripts.py", "password-reset:link", email], {
      cwd: API_DIR, encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" }, stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim().split(/\r?\n/).pop() ?? "";
  } catch {
    return "";
  }
}

/** Waits for a link other than `previous` (the email is queued after the answer). */
async function newLink(email: string, previous = ""): Promise<string> {
  let link = "";
  await expect
    .poll(() => (link = latestLink(email)), { timeout: 30_000, intervals: [500, 1000, 2000] })
    .not.toBe(previous);
  expect(link).toContain("/reset-password?token=");
  return link;
}

async function signInPage(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Login" }).click();
}

test.beforeAll(async () => {
  fx = createIsolationFixture(TAG);
  admin = await signedIn(fx.A.email);
  const made = await admin.post("/employees", {
    data: {
      first_name: "Pia", last_name: "Reset", username: `pwui_${run}`, email: EMAIL, password: FIRST_PW,
      unit_id: fx.A.unit_id,
    },
  });
  expect(made.status()).toBe(201);
  employeeId = (await made.json()).id;
});

test.afterAll(async () => {
  await admin?.dispose();
  if (fx) removeIsolationFixture(TAG);
});

/** Signs in over the API; returns the client (sessions in its cookies) and the status. */
async function loginAs(email: string, password: string) {
  const api = await request.newContext({ baseURL: API_URL });
  const res = await api.post("/auth/employee/login", { data: { email, password } });
  return { api, status: res.status() };
}

const loginStatus = async (email: string, password: string) => {
  const { api, status } = await loginAs(email, password);
  await api.dispose();
  return status;
};

test("the sign-in page offers 'Forgot password?', and asking says the same for any email", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: enAuth.forgotLink }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);

  const ask = async (email: string) => {
    await page.goto("/forgot-password");
    await page.getByLabel(enAuth.emailLabel).fill(email);
    await page.getByRole("button", { name: enAuth.forgot.submit }).click();
    await expect(page.getByRole("heading", { name: enAuth.forgot.sentTitle })).toBeVisible();
    await expect(page.getByText(enAuth.forgot.sent.replace("{email}", email))).toBeVisible();
  };
  await ask(`nobody-${run}@example.com`);
  expect(latestLink(`nobody-${run}@example.com`)).toBe("");
  await ask(EMAIL);
  await newLink(EMAIL);
});

test("a malformed email is caught before anything is sent", async ({ page }) => {
  await page.goto("/forgot-password");
  await page.getByLabel(enAuth.emailLabel).fill("not-an-email");
  await page.getByRole("button", { name: enAuth.forgot.submit }).click();
  await expect(page.getByText("Please enter a valid email address.")).toBeVisible();
});

test("the emailed link sets a new password once, then dies", async ({ page }) => {
  const link = await newLink(EMAIL);
  // a signed-in device that the reset must end
  const device = (await loginAs(EMAIL, FIRST_PW)).api;

  await page.goto(link);
  await expect(page.getByRole("heading", { name: enAuth.reset.title })).toBeVisible();
  await page.getByLabel(enAuth.reset.newPassword, { exact: true }).fill(SECOND_PW);
  await page.getByLabel(enAuth.reset.confirm).fill(`${SECOND_PW}-typo`);
  await page.getByRole("button", { name: enAuth.reset.submit }).click();
  await expect(page.getByText(enAuth.reset.mismatch)).toBeVisible();

  await page.getByLabel(enAuth.reset.newPassword, { exact: true }).fill("short");
  await page.getByLabel(enAuth.reset.confirm).fill("short");
  await page.getByRole("button", { name: enAuth.reset.submit }).click();
  await expect(page.getByText("Password must be at least 8 characters.")).toBeVisible();

  await page.getByLabel(enAuth.reset.newPassword, { exact: true }).fill(SECOND_PW);
  await page.getByLabel(enAuth.reset.confirm).fill(SECOND_PW);
  await page.getByRole("button", { name: enAuth.reset.submit }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText(enAuth.reset.done)).toBeVisible();

  expect(await loginStatus(EMAIL, FIRST_PW)).toBe(401);
  expect(await loginStatus(EMAIL, SECOND_PW)).toBe(200);
  expect((await device.get("/auth/session")).status()).toBe(401);
  await device.dispose();

  // the same link again
  await page.goto(link);
  await page.getByLabel(enAuth.reset.newPassword, { exact: true }).fill(THIRD_PW);
  await page.getByLabel(enAuth.reset.confirm).fill(THIRD_PW);
  await page.getByRole("button", { name: enAuth.reset.submit }).click();
  // the page's own alert, not Next's empty route announcer
  await expect(page.getByRole("alert").filter({ hasText: /invalid|expired|used/i })).toBeVisible();
  await expect(page.getByRole("link", { name: enAuth.reset.requestNew })).toBeVisible();
  expect(await loginStatus(EMAIL, SECOND_PW)).toBe(200);

  // and the new password signs in through the page
  await signInPage(page, EMAIL, SECOND_PW);
  await page.waitForURL((url) => url.pathname === "/");
});

test("a reset page without a token says so", async ({ page }) => {
  await page.goto("/reset-password");
  await expect(page.getByText(enAuth.reset.missingToken)).toBeVisible();
  await expect(page.getByLabel(enAuth.reset.newPassword)).toHaveCount(0);
});

test("the profile changes the password and signs the other devices out", async ({ page }) => {
  // another device, signed in with the password set by the reset
  const { api: device, status } = await loginAs(EMAIL, SECOND_PW);
  expect(status).toBe(200);

  await signInPage(page, EMAIL, SECOND_PW);
  await page.waitForURL((url) => url.pathname === "/");
  await page.goto("/profile");
  const P = enProfile.password;
  await expect(page.getByRole("heading", { name: P.title })).toBeVisible();

  await page.getByLabel(P.current).fill("not-my-password");
  await page.getByLabel(P.new, { exact: true }).fill(THIRD_PW);
  await page.getByLabel(P.confirm).fill(THIRD_PW);
  await page.getByRole("button", { name: P.submit }).click();
  await expect(page.getByRole("alert").filter({ hasText: /incorrect/i })).toBeVisible();

  await page.getByLabel(P.current).fill(SECOND_PW);
  await page.getByRole("button", { name: P.submit }).click();
  await expect(page.getByText(P.changed)).toBeVisible();

  // this browser goes on; the other device does not; only the new password works
  await page.reload();
  await expect(page.getByRole("heading", { name: P.title })).toBeVisible();
  expect((await device.get("/auth/session")).status()).toBe(401);
  await device.dispose();
  expect(await loginStatus(EMAIL, SECOND_PW)).toBe(401);
  expect(await loginStatus(EMAIL, THIRD_PW)).toBe(200);
});

test("an admin sends the employee a reset link from the edit screen", async ({ page }) => {
  const before = latestLink(EMAIL);
  await signInPage(page, fx.A.email, PASSWORD);
  await page.waitForURL((url) => url.pathname === "/");
  await page.goto("/employees");
  const row = page.locator("tbody tr", { hasText: EMAIL });
  await row.getByTitle(enTable.edit).click();
  const send = page.getByRole("button", { name: enEmployees.resetLink.button });
  await expect(send).toBeVisible();
  await send.click();
  await expect(page.getByText(enEmployees.resetLink.sent.replace("{email}", EMAIL))).toBeVisible();
  const link = await newLink(EMAIL, before);

  // the employee chooses a password with it (the admin never saw the link)
  await page.context().clearCookies();
  await page.goto(link);
  await page.getByLabel(enAuth.reset.newPassword, { exact: true }).fill(`Admin-sent-${run}`);
  await page.getByLabel(enAuth.reset.confirm).fill(`Admin-sent-${run}`);
  await page.getByRole("button", { name: enAuth.reset.submit }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await loginStatus(EMAIL, `Admin-sent-${run}`)).toBe(200);
});

test("the other organisation's admin cannot send that employee a link", async () => {
  const other = await signedIn(fx.B.email);
  const res = await other.post(`/passwords/employees/${employeeId}/reset-link`);
  expect(res.status()).toBe(404);
  await other.dispose();
});

test("the pages follow the language (Arabic, right to left)", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
  await page.goto("/forgot-password");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { name: /نسيت/ })).toBeVisible();
});
