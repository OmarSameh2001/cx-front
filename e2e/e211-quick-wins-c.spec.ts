import { expect, test, type APIRequestContext } from "@playwright/test";

import {
  ADMIN, FormShelf, WORDS, card, complaints, emailFor, expectNoSidewaysScroll, fillDetails, ok, signedInAs, speak,
  submitPublic, type MadeForm,
} from "./forms-e29";

// E2.11 batch C through the real screens: the logic check and the path tester
// in the builder, rules that read the respondent's unit and role, and
// questions required only when a rule holds, in English and Arabic. (The API
// side, the token-only unit and role and the cross-organisation checks are in
// e2e/e211-c-curl.sh and cx-api/tests/test_quick_wins_c_e211.py; the browser
// and the server agreeing on the rules is e2e/form-logic.spec.ts.)

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);
test.use({ actionTimeout: 15_000 });

let admin: APIRequestContext;
let shelf: FormShelf;
let unitId = 0;
let unitName = "";

const NEED = "Do you need a call back?";
const NUMBER = "Your number";
const ALWAYS = { "==": [1, 1] };
const rule = (key: string, value: unknown) => ({ "==": [{ var: `q.${key}` }, value] });
const star = (page: import("@playwright/test").Page, id: number) => card(page, id).locator("span.text-destructive", { hasText: "*" });

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
  const me = await ok(await admin.get("/auth/me"));
  expect(me.unit_id, "the admin has a unit").toBeGreaterThan(0);
  unitId = me.unit_id;
  const units = await ok(await admin.get("/lookups/units?limit=100"));
  unitName = units.find((u: { id: number }) => u.id === unitId).name;
});

test.afterAll(async () => {
  // each form takes a few requests to the shared database
  test.setTimeout(180_000);
  await shelf?.clear();
  await admin?.dispose();
});

/** A questionnaire to try paths on: a route that always jumps over the middle section. */
const skipping = (extra: object = {}) =>
  shelf.make({
    name: `E2E E2.11c check ${Date.now()}`,
    sections: [
      { id: 1, title: "Start", order: 0, routes: [{ when: ALWAYS, to: 3 }] },
      { id: 2, title: "Skipped", order: 1 },
      { id: 3, title: "Finish", order: 2 },
    ],
    fields: [
      { question: "First", type: "text", key: "first", order: 0, section_id: 1 },
      { question: "Never reached", type: "text", key: "second", order: 1, section_id: 2 },
      { question: "Last", type: "text", key: "last", order: 2, section_id: 3 },
    ],
    ...extra,
  });

/** Ends after the first section for people of the admin's unit. */
const byUnit = () =>
  shelf.make({
    name: `E2E E2.11c unit ${Date.now()}`,
    submitter_type: ["customer", "employee"],
    sections: [
      { id: 1, title: "Start", order: 0, routes: [{ when: { "==": [{ var: "respondent.unit" }, unitId] }, to: "end" }] },
      { id: 2, title: "More", order: 1 },
    ],
    fields: [
      { question: "First", type: "text", key: "first", order: 0, section_id: 1 },
      { question: "Second", type: "text", key: "second", order: 1, section_id: 2 },
    ],
  });

const callBack = (extra: object = {}): Promise<MadeForm> =>
  shelf.make({
    name: `E2E E2.11c required ${Date.now()}`,
    submitter_type: ["customer", "employee"],
    fields: [
      { question: NEED, type: "boolean", key: "need", order: 0 },
      { question: NUMBER, type: "text", key: "number", order: 1, config: { required_if: rule("need", true) } },
    ],
    ...extra,
  });

test.describe("an admin in the builder", () => {
  test.use({ storageState: ADMIN });

  test("sets 'required only if' and a rule on the respondent's unit, and saves them", async ({ page }) => {
    await page.goto("/form/create");
    await page.getByLabel("Untitled form").fill(`E2E E2.11c builder ${Date.now()}`);
    const question = page.getByLabel("Question", { exact: true });
    await question.first().fill(NEED);
    await page.getByRole("button", { name: "Single choice" }).first().click();
    await page.getByRole("button", { name: "Yes / No" }).click();

    await page.getByRole("button", { name: "Add question" }).click();
    await question.nth(1).fill(NUMBER);
    await page.getByRole("button", { name: "Required only if…" }).click();
    const required = page.getByTestId("required-if");
    // starts from the question just before: "is Yes"
    await expect(required.getByLabel("Condition", { exact: true })).toHaveValue("yes");
    await expect(required.getByText("Required only while these conditions hold")).toBeVisible();

    // a question for people of one unit: the respondent is a source of its own
    await page.getByRole("button", { name: "Show only if…" }).click();
    const shownIf = page.getByLabel("Question", { exact: true }).filter({ hasText: "Respondent's unit (signed in)" }).first();
    await shownIf.selectOption({ label: "Respondent's unit (signed in)" });
    await page.getByLabel("Value", { exact: true }).selectOption({ label: unitName });

    const created = page.waitForResponse((r) => r.url().endsWith("/forms") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save form" }).click();
    const res = await created;
    expect(res.status(), await res.text()).toBe(201);
    const body = await res.json();
    shelf.forms.push(body.id);
    const [need, number] = [...body.fields].sort((a: { order: number }, b: { order: number }) => a.order - b.order);
    expect(number.config.required_if).toEqual({ and: [{ and: [{ "==": [{ var: `q.${need.key}` }, true] }] }] });
    expect(number.visible_if).toEqual({ and: [{ and: [{ "==": [{ var: "respondent.unit" }, unitId] }] }] });
    expect(number.is_required).toBe(false);

    // after a reload the rule is still there
    await page.waitForURL(`**/form/${body.id}`);
    await page.reload();
    await expect(page.getByTestId("required-if")).toBeVisible();
    // making it always required drops the rule
    await page.getByLabel("Question", { exact: true }).nth(1).click();
    await page.locator("label").filter({ hasText: /^Required$/ }).nth(1).click();
    await expect(page.getByTestId("required-if")).toHaveCount(0);
  });

  test("the logic check names the section no route reaches, and the tester follows the path", async ({ page }) => {
    const form = await skipping();
    const quiet = complaints(page);
    await page.goto(`/form/${form.id}`);

    // the badge says so before the panel is open
    await expect(page.getByTestId("logic-warning-count")).toContainText("warning");
    await page.getByRole("button", { name: /Logic check and path tester/ }).click();
    const warnings = page.getByTestId("logic-warnings");
    await expect(warnings).toContainText('No route or default leads to the section "Skipped"');

    await page.getByTestId("logic-test-run").click();
    await expect(page.getByTestId("logic-test-path")).toContainText("Start → Finish");
    await expect(page.getByTestId("logic-test-skipped")).toContainText("Never reached");
    await expect(page.getByTestId("logic-test-shown")).not.toContainText("Never reached");
    await expect(page.getByTestId("logic-test-score")).toContainText("not scored");
    expect(quiet).toEqual([]);

    // fixing the form clears the warning
    await ok(
      await admin.patch(`/forms/${form.id}`, {
        data: { sections: [
          { id: 1, title: "Start", order: 0, routes: [{ when: rule("first", "skip"), to: 3 }] },
          { id: 2, title: "Skipped", order: 1 },
          { id: 3, title: "Finish", order: 2 },
        ] },
      })
    );
    await page.reload();
    await page.getByRole("button", { name: /Logic check and path tester/ }).click();
    await expect(page.getByTestId("logic-clean")).toBeVisible();
    await expect(page.getByTestId("logic-warning-count")).toHaveCount(0);
    // and the tester takes the answers the route reads
    await page.getByTestId(`logic-test-q-first`).locator("input, textarea").first().fill("skip");
    await page.getByTestId("logic-test-run").click();
    await expect(page.getByTestId("logic-test-path")).toContainText("Start → Finish");
    await page.getByTestId(`logic-test-q-first`).locator("input, textarea").first().fill("other");
    await page.getByTestId("logic-test-run").click();
    await expect(page.getByTestId("logic-test-path")).toContainText("Start → Skipped → Finish");
  });

  test("the tester tries a unit, and names a question a rule makes required", async ({ page }) => {
    const unit = await byUnit();
    await page.goto(`/form/${unit.id}`);
    await page.getByRole("button", { name: /Logic check and path tester/ }).click();
    await page.getByTestId("logic-test-run").click();
    await expect(page.getByTestId("logic-test-path")).toContainText("Start → More");
    await page.getByLabel("Test as a respondent in unit").selectOption({ label: unitName });
    await page.getByTestId("logic-test-run").click();
    await expect(page.getByTestId("logic-test-path")).toHaveText(/Path: Start$/);

    const form = await callBack();
    await page.goto(`/form/${form.id}`);
    await page.getByRole("button", { name: /Logic check and path tester/ }).click();
    await page.getByTestId(`logic-test-q-need`).getByRole("radio", { name: "Yes", exact: true }).check();
    await page.getByTestId("logic-test-run").click();
    await expect(page.getByTestId("logic-test-problems")).toContainText(NUMBER);
    await page.getByTestId(`logic-test-q-need`).getByRole("radio", { name: "No", exact: true }).check();
    await page.getByTestId("logic-test-run").click();
    await expect(page.getByTestId("logic-test-problems")).toHaveCount(0);
  });
});

test.describe("a customer", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("is asked for the number only while they need a call back, in the browser and on the server", async ({ page }) => {
    const form = await callBack();
    const quiet = complaints(page);
    await page.goto(`/public/form/${form.token}`);
    await fillDetails(page, "en", { email: emailFor("e211c"), first: "Omar", last: "Oman" });
    const number = form.f(NUMBER);
    await expect(card(page, number)).toBeVisible();
    await expect(star(page, number)).toHaveCount(0);

    await card(page, form.f(NEED)).getByRole("radio", { name: "Yes", exact: true }).check();
    await expect(star(page, number)).toHaveCount(1);
    // refused in the browser while it is blank
    await page.getByRole("button", { name: WORDS.en.submit, exact: true }).click();
    await expect(card(page, number).getByText(WORDS.en.required)).toBeVisible();

    // no longer needed: the star goes and the form can be sent
    await card(page, form.f(NEED)).getByRole("radio", { name: "No", exact: true }).check();
    await expect(star(page, number)).toHaveCount(0);
    await expect(card(page, number).getByText(WORDS.en.required)).toHaveCount(0);

    // needed again, and filled in
    await card(page, form.f(NEED)).getByRole("radio", { name: "Yes", exact: true }).check();
    await card(page, number).locator("input, textarea").first().fill("01234");
    const sent = await submitPublic(page, "en");
    const saved = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(saved.answers[String(number)]).toBe("01234");
    expect(quiet).toEqual([]);
  });

  test("a public link has no unit: the rule on it reads empty", async ({ page }) => {
    const form = await byUnit();
    await page.goto(`/public/form/${form.token}`);
    // the first section isn't the last, as it is for the admin's unit
    await expect(page.getByRole("button", { name: WORDS.en.next, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: WORDS.en.submit, exact: true })).toHaveCount(0);
  });

  test("Arabic: the star, the message and the layout read right to left", async ({ page }) => {
    const form = await shelf.make({
      name: `E2E E2.11c arabic ${Date.now()}`,
      fields: [
        { question: "هل تحتاج إلى اتصال؟", type: "boolean", key: "need", order: 0 },
        { question: "رقم هاتفك", type: "text", key: "number", order: 1, config: { required_if: rule("need", true) } },
      ],
      settings: { language: "ar" },
    });
    await speak(page, "ar");
    await page.goto(`/public/form/${form.token}`);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await fillDetails(page, "ar", { email: emailFor("e211c-ar"), first: "عمر", last: "عماني" });
    const number = form.f("رقم هاتفك");
    await card(page, form.f("هل تحتاج إلى اتصال؟")).getByRole("radio", { name: WORDS.ar.yes, exact: true }).check();
    await expect(star(page, number)).toHaveCount(1);
    await page.getByRole("button", { name: WORDS.ar.submit, exact: true }).click();
    await expect(card(page, number).getByText(WORDS.ar.required)).toBeVisible();
    await expectNoSidewaysScroll(page, "the Arabic form with a rule-required question");
    await card(page, number).locator("input, textarea").first().fill("٠١٢٣٤");
    await submitPublic(page, "ar");
  });
});

test.describe("an admin answering signed in", () => {
  test.use({ storageState: ADMIN });

  test("the unit from the token decides the path and what is required", async ({ page }) => {
    const unit = await byUnit();
    await page.goto(`/exam/${unit.id}`);
    // the admin's unit ends the form after the first section
    await expect(page.getByRole("heading", { name: "Start" })).toBeVisible();
    await expect(page.getByRole("button", { name: WORDS.en.next, exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: WORDS.en.submit, exact: true })).toBeVisible();

    const form = await shelf.make({
      name: `E2E E2.11c staff ${Date.now()}`,
      submitter_type: ["customer", "employee"],
      fields: [
        { question: "Staff note", type: "text", key: "note", order: 0, config: { required_if: { "==": [{ var: "respondent.unit" }, unitId] } } },
      ],
    });
    await page.goto(`/exam/${form.id}`);
    await expect(star(page, form.f("Staff note"))).toHaveCount(1);
  });

  test("Arabic: the logic panel reads right to left", async ({ page }) => {
    const form = await skipping();
    await speak(page, "ar");
    await page.goto(`/form/${form.id}`);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await page.getByRole("button", { name: /فحص المنطق واختبار المسار/ }).click();
    await expect(page.getByTestId("logic-warnings")).toContainText("لا يوجد مسار أو إعداد افتراضي يؤدي إلى القسم");
    await page.getByTestId("logic-test-run").click();
    await expect(page.getByTestId("logic-test-path")).toContainText("المسار");
    await expectNoSidewaysScroll(page, "the Arabic logic panel");
  });
});
