import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

import enOrganisation from "../messages/en/organisation.json";
import enPublic from "../messages/en/publicForm.json";
import { createIsolationFixture, removeIsolationFixture, signedIn, type IsoFixture } from "./isolation-fixture";
import { made, ok, type MadeForm } from "./forms-e29";
import { PASSWORD } from "./users";

// E2.10 T2.10.16-T2.10.19 through the real screens, in a throwaway
// organisation (the isolation fixture, tag e210p), so the seeded one keeps
// its colours. T2.10.16: the organisation's name and colours on its public
// form, in English and Arabic. T2.10.17: the domains panel says when custom
// domains aren't set up; on a host that isn't the app's (127.0.0.1 here,
// APP_HOSTS=localhost in playwright.config.ts) only public form links open.
// T2.10.18-19: a kiosk is added and given a code on the Organisation page,
// a tablet pairs with it, answers, starts again for the next person, keeps
// answers while offline and sends each one once when back online. (The API
// side, refusals and the other organisation are in e2e/e210-extras-curl.sh.)

test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);
test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });

const TAG = "e210p";
const K = enOrganisation.kiosks;
const D = enOrganisation.customDomains;
const run = Date.now();
const QUESTION = "How was your visit?";
const KIOSK_NAME = `Front desk ${run}`;
const BRANCH_NAME = `E2E kiosk branch ${run}`;
const PRIMARY = "#0F766E"; // hsl 175 77% 26%
const BACKGROUND = "#F0FDFA"; // rgb(240, 253, 250)

let fx: IsoFixture;
let A: APIRequestContext;
let form: MadeForm;
let orgName = "";

test.beforeAll(async () => {
  fx = createIsolationFixture(TAG);
  A = await signedIn(fx.A.email);
  orgName = (await ok(await A.get(`/organisations/${fx.A.org_id}`))).name;
  await ok(await A.post("/units", { data: { name: BRANCH_NAME, type: "branch", organisation_id: fx.A.org_id } }), 201);
  form = made(
    await ok(
      await A.post("/forms", {
        data: {
          name: `E2E kiosk form ${run}`,
          type: "questionnaire",
          submitter_type: ["customer"],
          settings: { anonymous: true },
          fields: [{ question: QUESTION, type: "single_choice", options: ["Good", "Bad"], order: 0, is_required: true }],
        },
      }),
      201
    )
  );
  await ok(await A.patch(`/organisations/${fx.A.org_id}`, { data: { branding: { primary_color: PRIMARY, background_color: BACKGROUND } } }));
});

test.afterAll(async () => {
  await A?.dispose();
  if (fx) removeIsolationFixture(TAG);
});

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Login" }).click();
  await page.waitForURL((url) => url.pathname === "/");
}

/** The organisation's name and colours are on the page. */
async function expectBranded(page: Page) {
  const brand = page.getByTestId("form-brand");
  await expect(brand).toBeVisible();
  await expect(brand).toContainText(orgName);
  const themed = page.locator('div[style*="--primary"]').first();
  await expect(themed).toHaveAttribute("style", /--primary:\s*175 77% 26%/);
  await expect(themed).toHaveCSS("background-color", "rgb(240, 253, 250)");
}

/** Answers the kiosk's one question and sends it. */
async function answer(page: Page, choice: "Good" | "Bad") {
  await page.getByRole("radio", { name: choice, exact: true }).check();
  await page.getByRole("button", { name: enPublic.submit, exact: true }).click();
}

test.describe("brand colours (T2.10.16)", () => {
  test("in English", async ({ page }) => {
    await page.goto(`/public/form/${form.token}`);
    await expect(page.getByText(QUESTION)).toBeVisible();
    await expectBranded(page);
  });

  test.describe("in Arabic", () => {
    test.use({ locale: "ar-EG" });
    test("right to left, still the organisation's", async ({ page }) => {
      await page.goto(`/public/form/${form.token}`);
      await expect(page.getByText(QUESTION)).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      await expectBranded(page);
    });
  });
});

test.describe("custom domains (T2.10.17)", () => {
  test("the panel says when domains aren't set up", async ({ page }) => {
    await signIn(page, fx.A.email);
    await page.goto("/organisation");
    const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: D.title, exact: true }) });
    await expect(panel.getByText(D.empty)).toBeVisible();
    await panel.getByLabel(D.hostname).fill(`forms-${run}.cx-e2e.test`);
    await panel.getByRole("button", { name: D.add, exact: true }).click();
    await expect(page.getByText("Custom domains aren't available right now")).toBeVisible();
    await expect(panel.getByText(D.empty)).toBeVisible();
  });

  test("another host opens public form links and nothing else", async () => {
    const other = await request.newContext({ baseURL: "http://127.0.0.1:3000" });
    try {
      for (const path of ["/login", "/", "/organisation", "/kiosk", `/form/${form.id}/submissions`]) {
        expect((await other.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
      }
      const link = await other.get(`/public/form/${form.token}`);
      expect(link.status()).toBe(200);
      expect(await link.text()).toContain("<html");
      // the app's own host still serves everything
      const app = await request.newContext({ baseURL: "http://localhost:3000" });
      expect((await app.get("/login")).status()).toBe(200);
      await app.dispose();
    } finally {
      await other.dispose();
    }
  });
});

test.describe("kiosks (T2.10.18, T2.10.19)", () => {
  let code = "";

  test("an admin adds a kiosk and makes its pairing code", async ({ page }) => {
    await signIn(page, fx.A.email);
    await page.goto("/organisation");
    const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: K.title, exact: true }) });
    await expect(panel.getByText(K.empty)).toBeVisible();
    await panel.getByRole("button", { name: K.new, exact: true }).click();
    await panel.getByLabel(K.name, { exact: true }).fill(KIOSK_NAME);
    // a select's name takes in its chosen option ("Form Choose…"): found by its label
    const select = (label: string) => panel.locator("label", { hasText: label }).locator("select");
    await expect(select(K.form).locator("option", { hasText: form.name })).toHaveCount(1);
    await select(K.form).selectOption({ label: form.name });
    await select(K.branch).selectOption({ label: BRANCH_NAME });
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(K.added)).toBeVisible();

    const row = panel.getByTestId("kiosk").filter({ hasText: KIOSK_NAME });
    await expect(row).toContainText(K.notPaired);
    await row.getByRole("button", { name: K.pair, exact: true }).click();
    code = ((await row.getByTestId("kiosk-code").textContent()) ?? "").trim();
    expect(code).toMatch(/^[A-Z0-9]{8}$/);

    // shorter waits between people, so the test doesn't sit through 8 seconds
    const kiosk = (await ok(await A.get("/kiosks"))).find((k: { name: string }) => k.name === KIOSK_NAME);
    await ok(await A.patch(`/kiosks/${kiosk.id}`, { data: { reset_seconds: 3 } }));
  });

  test("the tablet pairs, answers, and starts again for the next person", async ({ page, context }) => {
    expect(code).not.toBe("");
    await page.goto("/kiosk");
    await expect(page.getByRole("heading", { name: enPublic.kiosk.pairTitle })).toBeVisible();
    await page.getByLabel(enPublic.kiosk.code).fill("WRONG123");
    await page.getByRole("button", { name: enPublic.kiosk.pair, exact: true }).click();
    await expect(page.getByRole("heading", { name: enPublic.kiosk.pairTitle })).toBeVisible();

    await page.getByLabel(enPublic.kiosk.code).fill(code.toLowerCase());
    await page.getByRole("button", { name: enPublic.kiosk.pair, exact: true }).click();
    const bar = page.getByTestId("kiosk-bar");
    await expect(bar).toContainText(KIOSK_NAME);
    await expect(bar).toContainText(BRANCH_NAME);
    await expectBranded(page);
    // no CAPTCHA and no details: a kiosk proves itself
    await expect(page.getByLabel(enPublic.email)).toHaveCount(0);

    await answer(page, "Good");
    await expect(page.getByRole("heading", { name: enPublic.submittedTitle })).toBeVisible();
    await expect(page.getByText(QUESTION)).toHaveCount(0);
    // back to the start on its own, empty for the next person
    await expect(page.getByText(QUESTION)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("radio", { name: "Good", exact: true })).not.toBeChecked();

    // offline: answers stay on the tablet
    await context.setOffline(true);
    await expect(bar).toContainText(enPublic.kiosk.offline);
    await answer(page, "Bad");
    await expect(bar.getByRole("status")).toHaveText("1 answer waiting to send");
    await expect(page.getByText(QUESTION)).toBeVisible({ timeout: 10_000 });
    await answer(page, "Good");
    await expect(bar.getByRole("status")).toHaveText("2 answers waiting to send");

    // back online: each is sent, once
    await context.setOffline(false);
    await expect(bar.getByRole("status")).toHaveCount(0, { timeout: 30_000 });
    await expect(bar).not.toContainText(enPublic.kiosk.offline);

    const list = await ok(await A.get(`/submissions?form_id=${form.id}&limit=50`));
    expect(list.items).toHaveLength(3);
    const branch = (await ok(await A.get("/units?type=branch&limit=50"))).items?.find?.((u: { name: string }) => u.name === BRANCH_NAME);
    for (const s of list.items) {
      const detail = await ok(await A.get(`/submissions/${s.id}/detail`));
      expect(detail.subject_source).toBe("kiosk");
      if (branch) expect(s.subject_unit_id).toBe(branch.id);
    }

    // a reload keeps the pairing; the admin sees it paired
    await page.reload();
    await expect(bar).toContainText(KIOSK_NAME);
    const kiosk = (await ok(await A.get("/kiosks"))).find((k: { name: string }) => k.name === KIOSK_NAME);
    expect(kiosk.paired).toBe(true);
  });

  test("a new pairing unpairs the old tablet", async ({ page }) => {
    await page.goto("/kiosk");
    // a fresh context: pair it first
    const kiosk = (await ok(await A.get("/kiosks"))).find((k: { name: string }) => k.name === KIOSK_NAME);
    const first = await ok(await A.post(`/kiosks/${kiosk.id}/pairing`));
    await page.getByLabel(enPublic.kiosk.code).fill(first.code);
    await page.getByRole("button", { name: enPublic.kiosk.pair, exact: true }).click();
    await expect(page.getByTestId("kiosk-bar")).toContainText(KIOSK_NAME);

    await ok(await A.post(`/kiosks/${kiosk.id}/pairing`));
    await page.reload();
    await expect(page.getByText(enPublic.kiosk.unpaired)).toBeVisible();
    await expect(page.getByRole("heading", { name: enPublic.kiosk.pairTitle })).toBeVisible();
  });
});
