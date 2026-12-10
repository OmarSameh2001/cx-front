import { expect, test, type APIRequestContext } from "@playwright/test";

import enBuilder from "../messages/en/builder.json";
import {
  ADMIN, AGENT, FormShelf, card, complaints, emailFor, fillDetails, ok, signedInAs, speak, submitPublic, WORDS, type MadeForm,
} from "./forms-e29";

// E2.10, T2.10.1-T2.10.8: the Google Forms question options through the real
// screens. A customer meets response validation, "Other", checkbox limits,
// one response per column, a date without its year, a duration and a heart
// rating on the public link, in English and in Arabic; an admin turns the
// options on in the builder. (The API side, files and grading are in
// e2e/e210-curl.sh and cx-api/tests/test_google_forms_parity_e210.py.)

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000 });

let admin: APIRequestContext;
let shelf: FormShelf;
let form: MadeForm;

const Q = {
  code: "Receipt code",
  heard: "How did you hear of us?",
  bought: "What did you buy?",
  shifts: "Shifts",
  birthday: "Birthday",
  wait: "How long did you wait?",
  love: "Love it?",
  rank: "What matters most?",
};
const CODE_MESSAGE = "Use the code printed on your receipt";

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
  form = await shelf.make({
    name: `E2E E2.10 options ${Date.now()}`,
    fields: [
      { question: Q.code, type: "text", order: 0, config: { validation: { kind: "regex", op: "matches", value: "[A-Z]{3}-[0-9]{2}", message: CODE_MESSAGE } } },
      { question: Q.heard, type: "single_choice", options: ["Branch", "Online"], order: 1, config: { allow_other: true } },
      { question: Q.bought, type: "multi_choice", options: ["A", "B", "C"], order: 2, config: { min_selected: 2 } },
      { question: Q.shifts, type: "choice_grid", order: 3, config: { rows: ["Mon", "Tue"], columns: ["Early", "Late", "Off"], one_per_column: true } },
      { question: Q.birthday, type: "date", order: 4, config: { include_year: false } },
      { question: Q.wait, type: "time", order: 5, config: { mode: "duration" } },
      { question: Q.love, type: "rating", order: 6, config: { icon: "heart" } },
      { question: Q.rank, type: "ranking", order: 7, options: ["Price", "Speed", "Staff"] },
    ],
  });
});

test.afterAll(async () => {
  await shelf?.clear();
  await admin?.dispose();
});

test.describe("a customer", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("is held to each question's rules, writes their own answer, and sends it", async ({ page }) => {
    const quiet = complaints(page);
    await page.goto(`/public/form/${form.token}`);
    await fillDetails(page, "en", { email: emailFor("e210"), first: "Ola", last: "Options" });

    // a code in the wrong format and a single checkbox: each question says so
    await card(page, form.f(Q.code)).locator("textarea").fill("abc");
    await card(page, form.f(Q.bought)).getByRole("checkbox", { name: "A", exact: true }).check();
    await expect(card(page, form.f(Q.bought)).getByText("Choose at least 2.")).toBeVisible();
    await page.getByRole("button", { name: WORDS.en.submit, exact: true }).click();
    await expect(card(page, form.f(Q.code)).getByText(CODE_MESSAGE)).toBeVisible();
    await expect(card(page, form.f(Q.bought)).getByRole("alert")).toHaveText("Choose at least 2.");

    await card(page, form.f(Q.code)).locator("textarea").fill("ABC-12");
    await card(page, form.f(Q.bought)).getByRole("checkbox", { name: "B", exact: true }).check();

    // "Other": the radio, then the respondent's own words
    const heard = card(page, form.f(Q.heard));
    await heard.getByRole("radio", { name: "Other:" }).check();
    await heard.getByRole("textbox", { name: "Your answer" }).fill("A friend told me");

    // a column one row took can't be picked for another
    const shifts = card(page, form.f(Q.shifts));
    await shifts.getByRole("radio", { name: "Mon: Early", exact: true }).check();
    await expect(shifts.getByRole("radio", { name: "Tue: Early", exact: true })).toBeDisabled();
    await shifts.getByRole("radio", { name: "Tue: Late", exact: true }).check();

    // a day of the year, no year asked
    const birthday = card(page, form.f(Q.birthday));
    await birthday.getByRole("combobox", { name: "Month" }).selectOption({ label: "February" });
    await birthday.getByRole("combobox", { name: "Day" }).selectOption("29");

    const wait = card(page, form.f(Q.wait));
    await wait.getByLabel("Minutes").fill("12");
    await wait.getByLabel("Seconds").fill("30");

    await card(page, form.f(Q.love)).locator('input[type="radio"][value="4"]').check({ force: true });
    await expect(card(page, form.f(Q.love)).getByRole("radio", { name: "4 of 5" })).toBeChecked();

    const sent = await submitPublic(page, "en");
    expect(quiet).toEqual([]);
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(detail.answers).toEqual({
      [form.f(Q.code)]: "ABC-12",
      [form.f(Q.heard)]: "A friend told me",
      [form.f(Q.bought)]: ["A", "B"],
      [form.f(Q.shifts)]: { Mon: "Early", Tue: "Late" },
      [form.f(Q.birthday)]: "--02-29",
      [form.f(Q.wait)]: "00:12:30",
      [form.f(Q.love)]: 4,
    });
  });

  test("puts options in order with buttons, and must rank them all", async ({ page }) => {
    await page.goto(`/public/form/${form.token}`);
    await fillDetails(page, "en", { email: emailFor("e210-rank"), first: "Rana", last: "Ranks" });
    const rank = card(page, form.f(Q.rank));
    await rank.getByRole("button", { name: "Staff", exact: true }).click();
    await rank.getByRole("button", { name: "Price", exact: true }).click();
    await page.getByRole("button", { name: WORDS.en.submit, exact: true }).click();
    await expect(rank.getByRole("alert")).toHaveText("Put every option in order.");
    await rank.getByRole("button", { name: "Speed", exact: true }).click();
    // dragging has buttons that do the same
    await rank.getByRole("button", { name: "Move Price up" }).click();
    await expect(rank.getByRole("listitem")).toHaveText([/Price/, /Staff/, /Speed/]);
    await expect(rank.getByRole("button", { name: "Move Price up" })).toBeDisabled();
    const sent = await submitPublic(page, "en");
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(detail.answers[form.f(Q.rank)]).toEqual(["Price", "Staff", "Speed"]);
  });

  test("meets the same options in Arabic", async ({ page }) => {
    await speak(page, "ar");
    await page.goto(`/public/form/${form.token}`);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(card(page, form.f(Q.heard)).getByRole("radio", { name: "أخرى:" })).toBeVisible();
    await expect(card(page, form.f(Q.bought)).getByText("اختر 2 على الأقل.")).toBeVisible();
    await expect(card(page, form.f(Q.birthday)).getByRole("combobox", { name: "الشهر" }).locator("option", { hasText: "فبراير" })).toHaveCount(1);
    await expect(card(page, form.f(Q.wait)).getByLabel("الدقائق")).toBeVisible();
    // the question's own message is shown as it was written
    await fillDetails(page, "ar", { email: emailFor("e210-ar"), first: "علا", last: "الخيارات" });
    await card(page, form.f(Q.code)).locator("textarea").fill("abc");
    await page.getByRole("button", { name: WORDS.ar.submit, exact: true }).click();
    await expect(card(page, form.f(Q.code)).getByText(CODE_MESSAGE)).toBeVisible();
  });
});

test.describe("an admin", () => {
  test.use({ storageState: ADMIN });

test("turns the options on in the builder", async ({ page }) => {
  const b = enBuilder;
  const quiz = await shelf.make({
    name: `E2E E2.10 builder ${Date.now()}`,
    scoring: { enabled: true },
    fields: [
      { question: "Your city", type: "text", order: 0, score_weight: 1 },
      { question: "Pick one", type: "single_choice", options: ["Yes", "No"], order: 1 },
    ],
  });
  const quiet = complaints(page);
  await page.goto(`/form/${quiz.id}`);
  const cardOf = (question: string) =>
    // the innermost card holding the question (sections are cards too)
    page.locator("div.rounded-lg").filter({ has: page.locator(`input[aria-label="${b.question}"][value="${question}"]`) }).last();

  const city = cardOf("Your city");
  // a control inside its label is named by the label and its own value ("Response validation None")
  const named = (text: string) => city.getByLabel(new RegExp(`^${text}`));
  await named(b.validation.label).selectOption({ label: b.validation.kind.length });
  await named(b.validation.rule).selectOption({ label: b.validation.op.length.min });
  await named(b.validation.value).fill("3");
  await named(b.validation.message).fill("A city name, please");
  await city.getByRole("textbox", { name: b.acceptedPlaceholder }).fill("Riyadh");
  await city.getByRole("button", { name: b.addAccepted, exact: true }).click();
  await expect(city.getByText("Riyadh", { exact: true })).toBeVisible();

  const pick = cardOf("Pick one");
  await pick.getByLabel(b.allowOther).check();
  await pick.getByLabel(b.shuffleOptions).check();

  const saved = page.waitForResponse((r) => r.url().endsWith(`/forms/${quiz.id}`) && r.request().method() === "PATCH");
  // "Save draft" on a form that's on, "Save form" otherwise
  await page.getByRole("button", { name: new RegExp(`^(${b.saveDraft}|${b.saveForm})$`) }).click();
  expect((await saved).status()).toBe(200);

  const stored = await ok(await admin.get(`/forms/${quiz.id}`));
  const field = (q: string) => stored.fields.find((f: { question: string }) => f.question === q);
  expect(field("Your city").config.validation).toEqual({ kind: "length", op: "min", value: 3, message: "A city name, please" });
  expect(field("Your city").scoring).toEqual({ accepted: ["Riyadh"] });
  expect(field("Pick one").config).toMatchObject({ allow_other: true, shuffle_options: true });
  expect(quiet).toEqual([]);
});

  test("saves the draft by itself, undoes and redoes, and stops for another tab's newer draft", async ({ page }) => {
    const b = enBuilder;
    const draft = await shelf.make({
      name: `E2E E2.10 autosave ${Date.now()}`,
      fields: [{ question: "First wording", type: "text", order: 0 }],
    });
    const quiet = complaints(page);
    await page.goto(`/form/${draft.id}`);
    const status = page.getByRole("status").filter({ hasText: new RegExp(`${b.autosave.saved}|${b.autosave.unsaved}|Saving`) });
    await expect(status).toHaveText(b.autosave.saved);
    const question = page.locator(`input[aria-label="${b.question}"]`).first();

    // typed, then saved by itself two seconds later
    await question.fill("Second wording");
    await expect(status).toHaveText(b.autosave.unsaved);
    await expect(status).toHaveText(b.autosave.saved, { timeout: 10_000 });
    expect((await ok(await admin.get(`/forms/${draft.id}`))).fields[0].question).toBe("Second wording");

    // undo puts the first wording back (and saves that too); redo brings it back again
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.getByRole("button", { name: b.autosave.undo }).click();
    await expect(question).toHaveValue("First wording");
    await expect(status).toHaveText(b.autosave.saved, { timeout: 10_000 });
    expect((await ok(await admin.get(`/forms/${draft.id}`))).fields[0].question).toBe("First wording");
    await page.keyboard.press("Control+Y");
    await expect(question).toHaveValue("Second wording");

    // another tab saves first: this one stops and says so, and nothing is overwritten
    await expect(status).toHaveText(b.autosave.saved, { timeout: 10_000 });
    const elsewhere = await ok(await admin.get(`/forms/${draft.id}`));
    await ok(await admin.patch(`/forms/${draft.id}`, { data: { name: `${elsewhere.name} (other tab)` } }));
    await question.fill("Third wording");
    await expect(page.getByText(b.autosave.conflict)).toBeVisible({ timeout: 10_000 });
    expect((await ok(await admin.get(`/forms/${draft.id}`))).fields[0].question).toBe("Second wording");
    expect(quiet).toEqual([]);
  });

  test("has AI review the questions' wording and goes to the one it flags", async ({ page }) => {
    const b = enBuilder;
    const quiz = await shelf.make({
      name: `E2E E2.10 review ${Date.now()}`,
      fields: [
        { question: "How great was our amazing staff?", type: "scale", options: ["Bad", "Good"], order: 0 },
        { question: "Your email", type: "email", order: 1 },
      ],
    });
    let sent: { questions: { key: string; question: string }[] } | null = null;
    // the AI provider isn't called from the tests: its reply is given
    await page.route("**/ai/forms/review", async (route) => {
      sent = route.request().postDataJSON();
      await route.fulfill({
        json: {
          issues: [{
            question_key: quiz.key("How great was our amazing staff?"), kind: "leading", severity: "high",
            message: "It tells people the staff was great.", suggestion: "How would you rate the staff?",
          }],
        },
      });
    });
    await page.goto(`/form/${quiz.id}`);
    await page.getByRole("button", { name: b.review.title }).click();
    await page.getByRole("button", { name: b.review.run, exact: true }).click();
    await expect(page.getByText("It tells people the staff was great.")).toBeVisible();
    await expect(page.getByText(`${b.review.severity.high} · ${b.review.kind.leading}`)).toBeVisible();
    // only the questions went, nothing else
    expect(sent!.questions.map((q) => q.question)).toEqual(["How great was our amazing staff?", "Your email"]);
    expect(JSON.stringify(sent)).not.toContain("answers");
    await page.getByRole("button", { name: "How great was our amazing staff?" }).click();
    await expect(page.locator(`#field-card-${quiz.f("How great was our amazing staff?")}`)).toBeInViewport();
  });

  test("moves questions with buttons as well as by dragging", async ({ page }) => {
    const b = enBuilder;
    const order = await shelf.make({
      name: `E2E E2.10 move ${Date.now()}`,
      fields: [
        { question: "First question", type: "text", order: 0 },
        { question: "Second question", type: "text", order: 1 },
      ],
    });
    await page.goto(`/form/${order.id}`);
    const questions = page.locator(`input[aria-label="${b.question}"]`);
    await expect(questions).toHaveCount(2);
    const first = page.locator(`#field-card-${order.f("First question")}`);
    await expect(first.getByRole("button", { name: b.moveUp })).toBeDisabled();
    await first.getByRole("button", { name: b.moveDown }).click();
    await expect(questions.nth(0)).toHaveValue("Second question");
    await expect(questions.nth(1)).toHaveValue("First question");
    // saved like any other edit
    await expect(page.getByRole("status").filter({ hasText: b.autosave.saved })).toBeVisible({ timeout: 20_000 });
    const stored = await ok(await admin.get(`/forms/${order.id}`));
    const byOrder = [...stored.fields].sort((x: { order: number }, y: { order: number }) => x.order - y.order);
    expect(byOrder.map((f: { question: string }) => f.question)).toEqual(["Second question", "First question"]);
  });

  test("a new form left unsaved is offered back", async ({ page }) => {
    const b = enBuilder;
    await page.goto("/form/create");
    await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("cx.builder.new-form")).forEach((k) => localStorage.removeItem(k)));
    await page.reload();
    const name = `E2E E2.10 unsaved ${Date.now()}`;
    await page.getByPlaceholder(b.untitled).fill(name);
    // kept a second after the edit
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(page.getByText(b.autosave.restoreMessage)).toBeVisible();
    await page.getByRole("button", { name: b.autosave.restore, exact: true }).click();
    await expect(page.getByPlaceholder(b.untitled)).toHaveValue(name);
    // starting over forgets it
    await page.reload();
    await page.getByRole("button", { name: b.autosave.discard, exact: true }).click();
    await page.reload();
    await expect(page.getByText(b.autosave.restoreMessage)).toHaveCount(0);
  });
});

// T2.10.12: one question per screen, with the details first on a public link
const STEPPED = [
  { question: "Welcome", type: "heading", order: 0, help_text: "Three quick questions" },
  { question: "Your name for the receipt", type: "text", is_required: true, order: 1 },
  { question: "How was the wait?", type: "scale", options: ["Long", "Short"], is_required: true, order: 2 },
  { question: "Anything else?", type: "long_text", order: 3 },
];

test.describe("one question per screen", () => {
  test.describe("a customer", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("goes through the questions one at a time, and keeps their place through a refresh", async ({ page }) => {
      const stepped = await shelf.make({ name: `E2E E2.10 steps ${Date.now()}`, settings: { layout: "one_per_screen" }, fields: STEPPED });
      const quiet = complaints(page);
      const next = page.getByRole("button", { name: WORDS.en.next, exact: true });
      await page.goto(`/public/form/${stepped.token}`);
      // the details have a screen of their own
      await expect(page.getByText("Your name for the receipt")).toHaveCount(0);
      await fillDetails(page, "en", { email: emailFor("e210-steps"), first: "Sami", last: "Steps" });
      await next.click();
      // the heading comes with the first question, numbered 1
      await expect(page.getByText("Three quick questions")).toBeVisible();
      const name = card(page, stepped.f("Your name for the receipt"));
      await expect(name).toBeVisible();
      await expect(page.getByText("1. Your name for the receipt")).toBeVisible();
      await expect(page.getByText("How was the wait?")).toHaveCount(0);
      // Next checks the question on the screen
      await next.click();
      await expect(name.getByRole("alert")).toHaveText(WORDS.en.required);
      await name.locator("textarea").fill("Sami");
      await name.locator("textarea").press("Tab");
      await next.click();
      const wait = card(page, stepped.f("How was the wait?"));
      await expect(page.getByText("2. How was the wait?")).toBeVisible();
      await wait.getByRole("radio", { name: "2", exact: true }).check({ force: true });
      // a refresh lands on the same screen with the answers
      await page.reload();
      await expect(page.getByText("2. How was the wait?")).toBeVisible();
      await page.getByRole("button", { name: WORDS.en.previous, exact: true }).click();
      await expect(card(page, stepped.f("Your name for the receipt")).locator("textarea")).toHaveValue("Sami");
      await next.click();
      await next.click();
      await expect(page.getByText("3. Anything else?")).toBeVisible();
      const sent = await submitPublic(page, "en");
      const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
      expect(detail.answers).toEqual({
        [stepped.f("Your name for the receipt")]: "Sami",
        [stepped.f("How was the wait?")]: 2,
      });
      expect(quiet).toEqual([]);
    });
  });

  test.describe("an employee", () => {
    test.use({ storageState: AGENT });

    test("answers one question per screen on their own form page", async ({ page }) => {
      const stepped = await shelf.make({
        name: `E2E E2.10 staff steps ${Date.now()}`,
        submitter_type: ["employee"],
        settings: { layout: "one_per_screen" },
        fields: STEPPED,
      });
      await page.goto(`/exam/${stepped.id}`);
      await expect(page.getByText("1. Your name for the receipt")).toBeVisible();
      await expect(page.getByRole("button", { name: WORDS.en.previous, exact: true })).toHaveCount(0);
      const next = page.getByRole("button", { name: WORDS.en.next, exact: true });
      await card(page, stepped.f("Your name for the receipt")).locator("textarea").fill("Agent");
      await next.click();
      await card(page, stepped.f("How was the wait?")).getByRole("radio", { name: "1", exact: true }).check({ force: true });
      await next.click();
      await expect(page.getByText("3. Anything else?")).toBeVisible();
      await expect(next).toHaveCount(0);
      await expect(page.getByRole("button", { name: WORDS.en.submit, exact: true })).toBeVisible();
    });
  });
});
