import { expect, test, type APIRequestContext } from "@playwright/test";

import {
  ADMIN, AGENT, FormShelf, SAMPLES, WORDS, answerOn, card, complaints, emailFor, expectNoSidewaysScroll, fillDetails,
  isQuestion, ok, sampleAnswers, sampleFields, signedInAs, speak, submitPublic, visitor, type Lang, type MadeForm,
} from "./forms-e29";

// E2.9: every question type, in both languages, through the real screens.
// A customer answers all of them on the public link, an employee answers the
// same form signed in, and a reviewer reads the answers back. Each question
// says what's wrong with an answer, on the question, in the page's language.

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000 });

let admin: APIRequestContext;
let shelf: FormShelf;
const forms = {} as Record<Lang, MadeForm>;
const sent = {} as Record<Lang, { id: number; email: string }>;

const NAMES = {
  en: { form: "E2E all types", first: "Nora", last: "Types" },
  ar: { form: "E2E كل أنواع الأسئلة", first: "نورا", last: "الأنواع" },
};

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
  for (const lang of ["en", "ar"] as const) {
    forms[lang] = await shelf.make({
      name: `${NAMES[lang].form} ${Date.now()}`,
      submitter_type: ["customer", "employee"],
      settings: { show_progress: true, language: lang },
      fields: sampleFields(lang),
    });
  }
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await shelf?.clear();
  await admin?.dispose();
});

for (const lang of ["en", "ar"] as const) {
  test.describe(`a customer, in ${lang}`, () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("answers every question type on the public link", async ({ page }) => {
      const quiet = complaints(page);
      const form = forms[lang];
      await page.goto(`/public/form/${form.token}`);
      await expect(page.getByRole("heading", { name: form.name })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
      for (const s of SAMPLES[lang]) await expect(page.getByText(s.question, { exact: false }).first()).toBeVisible();
      // display blocks aren't numbered: the last question has the number of questions
      const questions = SAMPLES[lang].filter(isQuestion);
      await expect(page.getByText(`${questions.length}. ${questions[questions.length - 1].question}`)).toBeVisible();
      await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");

      sent[lang] = { id: 0, email: emailFor(`types-${lang}`) };
      await fillDetails(page, lang, { email: sent[lang].email, first: NAMES[lang].first, last: NAMES[lang].last });
      for (const s of questions) await answerOn(page, lang, s.type, form.f(s.question), s.answer);
      await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");

      sent[lang].id = (await submitPublic(page, lang)).submission_id;
      await expect(page.getByRole("heading", { name: lang === "ar" ? "تم الإرسال" : "Submitted" })).toBeVisible();
      expect(quiet).toEqual([]);

      // what the API stored is what was picked
      const detail = await ok(await admin.get(`/submissions/${sent[lang].id}/detail`));
      expect(detail.answers).toEqual(sampleAnswers(lang, form));
      expect(detail.contact).toMatchObject({ first_name: NAMES[lang].first, last_name: NAMES[lang].last });
    });

    test("is told, on the question, what's missing or wrong", async ({ page }) => {
      const form = forms[lang];
      const w = WORDS[lang];
      let posted = 0;
      page.on("request", (r) => {
        if (r.url().endsWith("/submit")) posted += 1;
      });
      await page.goto(`/public/form/${form.token}`);
      await fillDetails(page, lang, { email: emailFor("wrong"), first: NAMES[lang].first, last: NAMES[lang].last });
      await page.getByRole("button", { name: w.submit, exact: true }).click();
      // every question says so, and the first one is brought into view
      const questions = SAMPLES[lang].filter(isQuestion);
      await expect(page.locator('[id^="question-"] [role="alert"]')).toHaveCount(questions.length);
      await expect(card(page, form.f(questions[0].question)).getByText(w.required)).toBeVisible();
      await expect(card(page, form.f(questions[0].question))).toBeInViewport();

      for (const s of questions) await answerOn(page, lang, s.type, form.f(s.question), s.answer);
      await expect(page.locator('[id^="question-"] [role="alert"]')).toHaveCount(0);

      // typed answers that can't be right
      const of = (type: string) => form.f(questions.find((s) => s.type === type)!.question);
      const wrong: [string, string, Record<Lang, string>][] = [
        ["number", "21", { en: "Enter 20 or less.", ar: "أدخل 20 أو أقل." }],
        ["number", "0", { en: "Enter 1 or more.", ar: "أدخل 1 أو أكثر." }],
        ["number", "2.5", { en: "Enter a whole number.", ar: "أدخل رقمًا صحيحًا دون كسور." }],
        ["currency", "-1", { en: "Enter 0 or more.", ar: "أدخل 0 أو أكثر." }],
        ["currency", "1.999", { en: "Use at most 2 decimal places.", ar: "استخدم منزلتين عشريتين على الأكثر." }],
        ["email", "not-an-email", { en: "Enter a valid email address.", ar: "أدخل بريدًا إلكترونيًا صحيحًا." }],
        ["phone_number", "abc", { en: "Enter a valid phone number.", ar: "أدخل رقم هاتف صحيحًا." }],
      ];
      for (const [type, value, message] of wrong) {
        const right = questions.find((s) => s.type === type)!.answer;
        await answerOn(page, lang, type, of(type), value);
        await page.getByRole("button", { name: w.submit, exact: true }).click();
        await expect(card(page, of(type)).getByRole("alert"), `${type} ${value}`).toHaveText(message[lang]);
        // the form puts the keyboard on it a moment later: typing before that would land there
        await expect(card(page, of(type)).locator("input, textarea").first()).toBeFocused();
        await answerOn(page, lang, type, of(type), right);
        await expect(card(page, of(type)).getByRole("alert")).toHaveCount(0);
      }

      // a grid needs every row
      const grid = questions.find((s) => s.type === "likert")!;
      expect(posted).toBe(0);
      const rows = Object.keys(grid.answer as object);
      await page.reload(); // a refresh keeps the answers
      await expect(card(page, form.f(grid.question)).getByRole("radio", { checked: true })).toHaveCount(rows.length);
      expect(posted).toBe(0);
    });

    test("can be refused by the API itself, in their language", async () => {
      const form = forms[lang];
      const anyone = await visitor(lang);
      const answers = sampleAnswers(lang, form);
      const customer = { email: emailFor("api"), first_name: "A", last_name: "B" };
      const number = SAMPLES[lang].find((s) => s.type === "number")!;
      const tryWith = async (question: string, value: unknown) => {
        const res = await anyone.post(`/public/forms/${form.token}/submit`, {
          data: { customer, answers: { ...answers, [form.f(question)]: value } },
        });
        expect(res.status()).toBe(422);
        return res.json();
      };
      const tooBig = await tryWith(number.question, 21);
      expect(tooBig).toEqual({
        error: "submissions.answer_invalid",
        detail: lang === "ar"
          ? `الإجابة على "${number.question}" يجب ألا تزيد على 20`
          : `Answer to "${number.question}" must be at most 20`,
      });
      const missing = await tryWith(number.question, null);
      expect(missing).toEqual({
        error: "submissions.field_required",
        detail: lang === "ar" ? `يرجى الإجابة على: ${number.question}` : `Please answer: ${number.question}`,
      });
      // an Arabic reader gets no English with any type's refusal
      for (const s of SAMPLES[lang].filter((x) => isQuestion(x) && !["text", "long_text"].includes(x.type))) {
        const body = await tryWith(s.question, s.type === "email" || s.type === "phone_number" || s.type === "date" || s.type === "time" ? "?" : 99999.123);
        expect(body.error).toBe("submissions.answer_invalid");
        if (lang === "ar") expect(body.detail.replace(/YYYY-MM-DD|HH:MM/g, "")).not.toMatch(/[A-Za-z]{2,}/);
      }
      await anyone.dispose();
    });
  });

  test.describe(`an employee, in ${lang}`, () => {
    test.use({ storageState: AGENT });

    test("answers the same form signed in, over two sittings", async ({ page }) => {
      const form = forms[lang];
      const w = WORDS[lang];
      await speak(page, lang);
      const quiet = complaints(page);
      await page.goto(`/exam/${form.id}`);
      await expect(page.getByRole("heading", { name: form.name })).toBeVisible();
      const questions = SAMPLES[lang].filter(isQuestion);
      const half = Math.floor(questions.length / 2);
      for (const s of questions.slice(0, half)) await answerOn(page, lang, s.type, form.f(s.question), s.answer);
      // an answer taken back stays taken back
      const dropdown = questions.find((s) => s.type === "dropdown")!;
      const saved = page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PATCH");
      await page.getByRole("button", { name: lang === "ar" ? "حفظ كمسودة" : "Save draft" }).click();
      expect((await saved).status()).toBe(200);
      await card(page, form.f(dropdown.question)).getByRole("combobox").selectOption("");
      const again = page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PATCH");
      await page.getByRole("button", { name: lang === "ar" ? "حفظ كمسودة" : "Save draft" }).click();
      expect((await again).status()).toBe(200);

      // leaving and coming back finds the answers where they were
      page.on("dialog", (d) => void d.accept());
      await page.reload();
      await expect(page.getByRole("heading", { name: form.name })).toBeVisible();
      const single = questions.find((s) => s.type === "single_choice")!;
      await expect(card(page, form.f(single.question)).getByRole("radio", { name: String(single.answer), exact: true })).toBeChecked();
      await expect(card(page, form.f(dropdown.question)).getByRole("combobox")).toHaveValue("");

      await page.getByRole("button", { name: w.submit, exact: true }).click();
      await expect(card(page, form.f(dropdown.question)).getByRole("alert")).toHaveText(w.required);
      await answerOn(page, lang, "dropdown", form.f(dropdown.question), dropdown.answer);
      for (const s of questions.slice(half)) await answerOn(page, lang, s.type, form.f(s.question), s.answer);
      await page.getByRole("button", { name: w.submit, exact: true }).click();
      const done = page.waitForResponse((r) => r.url().endsWith("/submit") && r.request().method() === "POST");
      await page.getByRole("alertdialog").getByRole("button", { name: w.submit, exact: true }).click();
      const res = await done;
      expect(res.status(), await res.text()).toBe(200);
      const id = (await res.json()).id;
      await page.waitForURL(`**/submissions/${id}`);
      expect(quiet).toEqual([]);
      const detail = await ok(await admin.get(`/submissions/${id}/detail`));
      expect(detail.answers).toEqual(sampleAnswers(lang, form));
    });
  });

  test.describe(`a reviewer, in ${lang}`, () => {
    test.use({ storageState: ADMIN });

    test("reads every answer back, and the page fits a phone", async ({ page }) => {
      await speak(page, lang);
      const quiet = complaints(page);
      await page.goto(`/submissions/${sent[lang].id}`);
      await expect(page.getByRole("link", { name: sent[lang].email })).toBeVisible();
      for (const s of SAMPLES[lang].filter(isQuestion)) {
        const box = page.locator("div.rounded-lg").filter({ has: page.getByText(`. ${s.question}`, { exact: false }) }).last();
        if (s.shown) await expect(box, s.question).toContainText(s.shown);
      }
      // the raw values never show
      await expect(page.getByText("true", { exact: true })).toHaveCount(0);
      await page.setViewportSize({ width: 375, height: 740 });
      await expectNoSidewaysScroll(page, "single response on a phone");
      expect(quiet).toEqual([]);
    });

    test("sees a chart or a summary for every question", async ({ page }) => {
      await speak(page, lang);
      const quiet = complaints(page);
      await page.goto(`/form/${forms[lang].id}/results`);
      for (const s of SAMPLES[lang].filter(isQuestion)) {
        await expect(page.getByRole("region", { name: s.question })).toBeVisible();
      }
      await page.setViewportSize({ width: 375, height: 740 });
      await expectNoSidewaysScroll(page, "results on a phone");
      expect(quiet).toEqual([]);
    });
  });
}
