import { expect, test, type APIRequestContext } from "@playwright/test";

import {
  ADMIN, FormShelf, card, complaints, emailFor, fillDetails, ok, signedInAs, speak, submitPublic, visitor, type MadeForm,
} from "./forms-e29";

// E2.11 batch B through the real screens: the response limit, "None of the
// above", the consent notice and the email-copy note, in English and Arabic.
// (The API side, the race on the last place and the cross-organisation checks
// are in e2e/e211-b-curl.sh and cx-api/tests/test_quick_wins_b_e211.py.)

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000 });

let admin: APIRequestContext;
let shelf: FormShelf;

const COLOURS = "Which colours?";
const NOTICE = "We keep your answers for a year.";

const colours = (extra: object = {}) => ({
  question: COLOURS, type: "multi_choice", order: 0, key: "colours",
  options: ["Red", "Blue", "None of the above"], config: { exclusive_option: "None of the above" }, ...extra,
});

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
});

test.afterAll(async () => {
  await shelf?.clear();
  await admin?.dispose();
});

test.describe("an admin", () => {
  test.use({ storageState: ADMIN });

  test("sets the limit, the notice, the copy and the exclusive option in the builder", async ({ page }) => {
    const form = await shelf.make({
      name: `E2E E2.11b builder ${Date.now()}`,
      fields: [{ question: COLOURS, type: "multi_choice", order: 0, options: ["Red", "Blue", "None of the above"] }],
    });
    await page.goto(`/form/${form.id}`);
    await page.getByRole("button", { name: /^Responses/ }).click();

    await page.getByTestId("response-limit").fill("25");
    await page.getByLabel("Ask respondents to accept a notice first").check();
    // starts with a sentence to edit
    await expect(page.getByTestId("consent-text")).toHaveValue(/I agree/);
    await page.getByTestId("consent-text").fill(NOTICE);
    await page.getByLabel("Email respondents a copy of their answers").check();
    await page.getByLabel('"None of the above" option').selectOption({ label: "None of the above" });

    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect.poll(async () => {
      const body = await ok(await admin.get(`/forms/${form.id}`));
      return [
        body.settings.response_limit, body.settings.consent, body.settings.email_receipt,
        body.fields[0].config.exclusive_option,
      ];
    }).toEqual([25, { text: NOTICE, required: true }, true, "None of the above"]);

    // turning the notice off clears it
    await page.getByLabel("Ask respondents to accept a notice first").uncheck();
    await expect(page.getByTestId("consent-text")).toHaveCount(0);
  });
});

test.describe("a customer", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("ticks the notice first, picks 'None of the above' alone, and the tick is kept", async ({ page }) => {
    const form: MadeForm = await shelf.make({
      name: `E2E E2.11b consent ${Date.now()}`,
      fields: [colours()],
      settings: { consent: { text: NOTICE, required: true }, email_receipt: true },
    });
    const quiet = complaints(page);
    await page.goto(`/public/form/${form.token}`);

    // nothing to answer until the notice is accepted
    await expect(page.getByText(NOTICE)).toBeVisible();
    await expect(page.getByText("A copy of your answers will be emailed to you.")).toBeVisible();
    await expect(card(page, form.f(COLOURS))).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Submit", exact: true })).toHaveCount(0);
    await page.getByTestId("consent-box").check();

    await fillDetails(page, "en", { email: emailFor("e211b"), first: "Omar", last: "Oman" });
    const box = card(page, form.f(COLOURS));
    const red = box.getByRole("checkbox", { name: "Red", exact: true });
    const blue = box.getByRole("checkbox", { name: "Blue", exact: true });
    const none = box.getByRole("checkbox", { name: "None of the above", exact: true });
    await red.check();
    await blue.check();
    await none.check();
    await expect(none).toBeChecked();
    await expect(red).not.toBeChecked();
    await expect(blue).not.toBeChecked();
    // picking another option lets go of it again
    await red.check();
    await expect(red).toBeChecked();
    await expect(none).not.toBeChecked();
    await none.check();

    const sent = await submitPublic(page, "en");
    expect(sent.submission_id).toBeGreaterThan(0);
    const saved = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(saved.answers[String(form.f(COLOURS))]).toEqual(["None of the above"]);
    expect(Math.abs(Date.now() - Date.parse(saved.consent_accepted_at))).toBeLessThan(120_000);
    expect(quiet).toEqual([]);
  });

  test("an optional notice doesn't hide the form", async ({ page }) => {
    const form = await shelf.make({
      name: `E2E E2.11b optional ${Date.now()}`,
      fields: [colours()],
      settings: { consent: { text: NOTICE, required: false } },
    });
    await page.goto(`/public/form/${form.token}`);
    await expect(page.getByText(NOTICE)).toBeVisible();
    await expect(card(page, form.f(COLOURS))).toBeVisible();
    await fillDetails(page, "en", { email: emailFor("e211b-opt"), first: "Omar", last: "Oman" });
    const sent = await submitPublic(page, "en");
    const saved = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(saved.consent_accepted_at).toBeNull();
  });

  test("a form that reached its limit shows its closed message instead of questions", async ({ page }) => {
    const form = await shelf.make({
      name: `E2E E2.11b limit ${Date.now()}`,
      fields: [colours()],
      settings: { response_limit: 1, closed_message: "All places are taken." },
    });
    const first = await visitor();
    await ok(
      await first.post(`/public/forms/${form.token}/submit`, {
        data: {
          customer: { email: emailFor("e211b-lim"), first_name: "Sam", last_name: "First" },
          answers: { [form.f(COLOURS)]: ["Red"] },
        },
      }),
      201
    );
    await first.dispose();
    const late = await visitor();
    const res = await late.post(`/public/forms/${form.token}/submit`, {
      data: {
        customer: { email: emailFor("e211b-lim2"), first_name: "Sam", last_name: "Late" },
        answers: { [form.f(COLOURS)]: ["Red"] },
      },
    });
    expect(res.status()).toBe(409);
    await late.dispose();

    await page.goto(`/public/form/${form.token}`);
    await expect(page.getByText("All places are taken.")).toBeVisible();
    await expect(card(page, form.f(COLOURS))).toHaveCount(0);
  });

  test("Arabic: the notice and the exclusive option read right to left", async ({ page }) => {
    const notice = "نحتفظ بإجاباتك لمدة عام.";
    const form = await shelf.make({
      name: `E2E E2.11b arabic ${Date.now()}`,
      fields: [colours({ options: ["أحمر", "أزرق", "لا شيء مما سبق"], config: { exclusive_option: "لا شيء مما سبق" } })],
      settings: { consent: { text: notice, required: true }, email_receipt: true, language: "ar" },
    });
    await speak(page, "ar");
    await page.goto(`/public/form/${form.token}`);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByText(notice)).toBeVisible();
    await expect(page.getByText("ستصلك نسخة من إجاباتك بالبريد الإلكتروني.")).toBeVisible();
    await expect(card(page, form.f(COLOURS))).toHaveCount(0);
    await page.getByTestId("consent-box").check();

    await fillDetails(page, "ar", { email: emailFor("e211b-ar"), first: "عمر", last: "عماني" });
    const box = card(page, form.f(COLOURS));
    await box.getByRole("checkbox", { name: "أحمر", exact: true }).check();
    await box.getByRole("checkbox", { name: "لا شيء مما سبق", exact: true }).check();
    await expect(box.getByRole("checkbox", { name: "أحمر", exact: true })).not.toBeChecked();
    const sent = await submitPublic(page, "ar");
    const saved = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(saved.answers[String(form.f(COLOURS))]).toEqual(["لا شيء مما سبق"]);
  });
});
