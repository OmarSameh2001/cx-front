import { readFileSync } from "node:fs";

import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import arBuilder from "../messages/ar/builder.json";
import arCommon from "../messages/ar/common.json";
import arResults from "../messages/ar/results.json";
import arSubmissions from "../messages/ar/submissions.json";
import enBuilder from "../messages/en/builder.json";
import enCommon from "../messages/en/common.json";
import enResults from "../messages/en/results.json";
import enSubmissions from "../messages/en/submissions.json";
import {
  ADMIN, FormShelf, WORDS, answerOn, card, complaints, emailFor, expectNoSidewaysScroll, fillDetails, made, ok, signedInAs,
  speak, submitPublic, type Lang, type MadeForm,
} from "./forms-e29";

// T2.9.1: build a form with logic and scoring in the builder, answer it by
// its public link, check the results. Nothing is set up through the API: an
// admin builds it with the screens, customers answer it with theirs, and the
// admin reads the results. Once in English and once in Arabic, with the app,
// the questions and the answers in that language.

test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);
test.use({ actionTimeout: 15_000 });

const M = {
  en: { builder: enBuilder, common: enCommon, results: enResults, submissions: enSubmissions },
  ar: { builder: arBuilder, common: arCommon, results: arResults, submissions: arSubmissions },
};

const TEXT = {
  en: {
    name: "E2E visit survey", description: "Two minutes about your visit",
    s1: "Your visit", s2: "Our staff", s3: "Make it right",
    rate: "How was your visit?", wrong: "What went wrong?", helpful: "Was our staff helpful?",
    options: ["Yes, always", "Not really"], phone: "Where can we reach you?",
    good: "Delighted", bad: "Let down", thanks: "Thank you!", thanksBody: "See you again soon.", sorry: "We're sorry", sorryBody: "We'll call you today.",
    happy: { first: "Hana", last: "Happy" }, upset: { first: "Omar", last: "Upset" }, complaint: "I waited an hour", tag: "csat",
  },
  ar: {
    name: "E2E استبيان الزيارة", description: "دقيقتان عن زيارتك",
    s1: "زيارتك", s2: "موظفونا", s3: "نصحح الخطأ",
    rate: "كيف كانت زيارتك؟", wrong: "ما الذي حدث؟", helpful: "هل كان موظفونا متعاونين؟",
    options: ["نعم, دائمًا", "ليس حقًا"], phone: "كيف نتواصل معك؟",
    good: "سعيد جدًا", bad: "غير راضٍ", thanks: "شكرًا لك!", thanksBody: "نراك قريبًا.", sorry: "نعتذر منك", sorryBody: "سنتصل بك اليوم.",
    happy: { first: "هناء", last: "سعيد" }, upset: { first: "عمر", last: "غاضب" }, complaint: "انتظرت ساعة كاملة", tag: "csat",
  },
};

let admin: APIRequestContext;
let shelf: FormShelf;
const built = {} as Record<Lang, MadeForm>;
const people = {} as Record<Lang, { happy: string; upset: string }>;
const responses = {} as Record<Lang, { happy: number; upset: number }>;

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await shelf?.clear();
  await admin?.dispose();
});

/** A question's card in the builder, by its place on the page. */
const question = (page: Page, lang: Lang, n: number): Locator =>
  page.locator(`input[aria-label="${M[lang].builder.question}"]`).nth(n).locator('xpath=ancestor::div[contains(@class,"rounded-lg")][1]');

async function setType(page: Page, lang: Lang, n: number, type: keyof typeof enBuilder.fieldType): Promise<void> {
  const box = question(page, lang, n);
  await box.getByRole("button", { name: M[lang].builder.fieldType.single_choice, exact: true }).first().click();
  await box.getByRole("button", { name: M[lang].builder.fieldType[type], exact: true }).last().click();
}

for (const lang of ["en", "ar"] as const) {
  const b = M[lang].builder;
  const x = TEXT[lang];

  test.describe(`admin, in ${lang}`, () => {
    test.use({ storageState: ADMIN });

    test("builds a form with sections, logic, routes, scoring and endings", async ({ page }) => {
      const quiet = complaints(page);
      await speak(page, lang);
      await page.goto("/form/create");
      await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
      await page.getByLabel(b.untitled).fill(`${x.name} ${Date.now()}`);
      await page.getByLabel(b.descriptionPlaceholder).fill(x.description);
      await page.getByRole("button", { name: b.submitter.customer, exact: true }).click();
      await page.getByRole("button", { name: b.submitter.employee, exact: true }).click();

      // three sections
      await page.getByRole("button", { name: b.addSections, exact: true }).click();
      await page.getByRole("button", { name: b.addSection, exact: true }).click();
      await page.getByRole("button", { name: b.addSection, exact: true }).click();
      const titles = page.getByLabel(b.sectionTitle, { exact: true });
      await expect(titles).toHaveCount(3);
      for (const [i, title] of [x.s1, x.s2, x.s3].entries()) await titles.nth(i).fill(title);
      const addTo = (section: number) =>
        titles.nth(section).locator('xpath=ancestor::div[contains(@class,"gap-3")][contains(@class,"flex-col")][last()]');

      // section 1: a rating, and a follow-up only for a low one
      await page.locator(`input[aria-label="${b.question}"]`).first().fill(x.rate);
      await setType(page, lang, 0, "rating");
      await question(page, lang, 0).getByText(b.required, { exact: true }).click();
      const adders = page.getByRole("button", { name: b.addQuestion, exact: true });
      await adders.nth(0).click();
      await page.locator(`input[aria-label="${b.question}"]`).nth(1).fill(x.wrong);
      await setType(page, lang, 1, "long_text");
      const followUp = question(page, lang, 1);
      await followUp.getByRole("button", { name: b.logic.addShowIf }).click();
      await followUp.getByLabel(b.logic.operator, { exact: true }).selectOption("lte");
      await followUp.getByLabel(b.logic.value, { exact: true }).fill("2");

      // section 2: a choice with a comma in it
      await adders.nth(1).click();
      await page.locator(`input[aria-label="${b.question}"]`).nth(2).fill(x.helpful);
      const choice = question(page, lang, 2);
      for (const [i, option] of x.options.entries()) {
        await choice.getByLabel(b.option.replace("{number}", String(i + 1)), { exact: true }).fill(option);
      }
      // section 3: how to reach them
      await adders.nth(2).click();
      await page.locator(`input[aria-label="${b.question}"]`).nth(3).fill(x.phone);
      await setType(page, lang, 3, "phone_number");
      await question(page, lang, 3).getByText(b.required, { exact: true }).click();

      // a low rating goes to section 3; section 2 ends the form
      const sections = page.locator("select").filter({ has: page.locator("option", { hasText: b.endForm }) });
      await addTo(0).getByRole("button", { name: b.logic.addRoute, exact: true }).first().click();
      const route = page.getByText(b.logic.routeNumber.replace("{number}", "1"), { exact: true }).locator("xpath=ancestor::div[contains(@class,'bg-muted/20')]");
      // it starts from the question before it: ask about the rating instead
      const ask = { number: "1", question: x.rate };
      await route.getByLabel(b.logic.question, { exact: true }).selectOption({
        label: b.logic.questionOption.replace("{number}", ask.number).replace("{question}", ask.question),
      });
      await route.getByLabel(b.logic.operator, { exact: true }).selectOption("lte");
      await route.getByLabel(b.logic.value, { exact: true }).fill("2");
      await route.locator("select").last().selectOption({ label: b.sectionLabelTitled.replace("{number}", "3").replace("{title}", x.s3) });
      // "after this section, go to" of section 2
      const after = page.getByLabel(b.afterSection);
      await after.nth(1).selectOption({ label: b.endForm });
      expect(await sections.count()).toBeGreaterThanOrEqual(3);

      // scoring: weights, a correct answer, a pass mark and bands
      await page.getByRole("button", { name: new RegExp(`^${b.scoringEditor.title}`) }).click();
      await page.getByLabel(b.scoringEditor.scoreThisForm).check();
      await page.getByLabel(b.scoringEditor.passMark).fill("60");
      for (const [label, from] of [[x.good, "60"], [x.bad, "0"]]) {
        await page.getByRole("button", { name: b.scoringEditor.addBand, exact: true }).click();
        await page.getByLabel(b.scoringEditor.bandLabel, { exact: true }).last().fill(label);
        await page.getByLabel(b.scoringEditor.bandFrom, { exact: true }).last().fill(from);
      }
      await question(page, lang, 0).getByLabel(b.scoreWeight, { exact: true }).fill("2");
      await question(page, lang, 2).getByLabel(b.correctAnswer).selectOption({ label: x.options[0] });
      await question(page, lang, 2).getByLabel(b.scoreWeight, { exact: true }).fill("1");

      // the rating counts as satisfaction
      await question(page, lang, 0).locator(`input[aria-label="${b.question}"]`).click();
      const tag = question(page, lang, 0).getByLabel(b.tags.add);
      await tag.fill(x.tag);
      await tag.press("Enter");

      // endings: sorry on section 3, thanks for a good score
      await page.getByRole("button", { name: new RegExp(`^${b.behaviour.title}`) }).click();
      await page.getByRole("button", { name: b.behaviour.addEnding, exact: true }).click();
      await page.getByLabel(b.behaviour.endingTitle, { exact: true }).first().fill(x.sorry);
      await page.getByLabel(b.behaviour.endingMessage, { exact: true }).first().fill(x.sorryBody);
      await page.getByLabel(b.behaviour.endedOn).first().selectOption({ label: x.s3 });
      await page.getByRole("button", { name: b.behaviour.addEnding, exact: true }).click();
      await page.getByLabel(b.behaviour.endingTitle, { exact: true }).last().fill(x.thanks);
      await page.getByLabel(b.behaviour.endingMessage, { exact: true }).last().fill(x.thanksBody);
      await page.getByLabel(b.behaviour.minScore, { exact: true }).last().fill("60");
      await page.getByLabel(b.behaviour.showProgress).check();
      await page.getByLabel(b.behaviour.language, { exact: false }).selectOption(lang);

      const created = page.waitForResponse((r) => r.url().endsWith("/forms") && r.request().method() === "POST");
      await page.getByRole("button", { name: b.saveForm, exact: true }).click();
      const res = await created;
      expect(res.status(), await res.text()).toBe(201);
      const body = await res.json();
      shelf.forms.push(body.id);
      built[lang] = made(body);
      await page.waitForURL(`**/form/${body.id}`);

      // saved as built
      const f = built[lang];
      const rating = f.key(x.rate);
      const field = (q: string) => body.fields.find((i: { question: string }) => i.question === q);
      expect(body.settings.language).toBe(lang);
      expect(body.scoring).toMatchObject({ enabled: true, pass_mark: 60 });
      expect(body.scoring.bands).toEqual([{ label: x.bad, min_score: 0 }, { label: x.good, min_score: 60 }]);
      expect(field(x.rate)).toMatchObject({ type: "rating", score_weight: 2, is_required: true, tags: ["csat"], section_id: 1 });
      expect(JSON.stringify(field(x.wrong).visible_if)).toContain(`{"<=":[{"var":"q.${rating}"},2]}`);
      expect(field(x.helpful)).toMatchObject({ options: x.options, right_answer: x.options[0], score_weight: 1, section_id: 2 });
      expect(body.sections.map((s: { title: string }) => s.title)).toEqual([x.s1, x.s2, x.s3]);
      expect(body.sections[0].routes).toHaveLength(1);
      expect(body.sections[0].routes[0].to).toBe(3);
      expect(body.sections[1].next_section_id).toBe("end");
      expect(body.current_version.number).toBe(1);

      // and it comes back the same after a reload
      await page.reload();
      await expect(titles.nth(2)).toHaveValue(x.s3);
      await expect(page.locator(`input[aria-label="${b.question}"]`).nth(2)).toHaveValue(x.helpful);
      await page.setViewportSize({ width: 375, height: 740 });
      await expectNoSidewaysScroll(page, "the builder on a phone");
      expect(quiet).toEqual([]);
    });
  });

  test.describe(`customers, in ${lang}`, () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("a happy one skips the follow-up and is thanked", async ({ page }) => {
      const quiet = complaints(page);
      people[lang] = { happy: emailFor(`happy-${lang}`), upset: emailFor(`upset-${lang}`) };
      responses[lang] = { happy: 0, upset: 0 };
      const f = built[lang];
      const w = WORDS[lang];
      await page.goto(`/public/form/${f.token}`);
      await expect(page.getByRole("heading", { name: x.s1 })).toBeVisible();
      await expect(page.getByText(x.description)).toBeVisible();
      await expect(page.getByText(x.wrong)).toHaveCount(0);

      // details and required answers are asked for before moving on
      await page.getByRole("button", { name: w.next, exact: true }).click();
      await expect(page.getByRole("heading", { name: x.s1 })).toBeVisible();
      await fillDetails(page, lang, { email: people[lang].happy, ...x.happy });
      await page.getByRole("button", { name: w.next, exact: true }).click();
      await expect(card(page, f.f(x.rate)).getByRole("alert")).toHaveText(w.required);

      await answerOn(page, lang, "rating", f.f(x.rate), 5);
      await expect(card(page, f.f(x.rate)).getByRole("alert")).toHaveCount(0);
      await expect(page.getByText(x.wrong)).toHaveCount(0);
      await page.getByRole("button", { name: w.next, exact: true }).click();
      await expect(page.getByRole("heading", { name: x.s2 })).toBeVisible();
      await answerOn(page, lang, "single_choice", f.f(x.helpful), x.options[0]);
      // section 2 is the end of this path
      await expect(page.getByRole("button", { name: w.next, exact: true })).toHaveCount(0);
      // a refresh comes back to this page with everything in it
      await page.reload();
      await expect(page.getByRole("heading", { name: x.s2 })).toBeVisible();
      await expect(card(page, f.f(x.helpful)).getByRole("radio", { name: x.options[0], exact: true })).toBeChecked();

      const sent = await submitPublic(page, lang);
      responses[lang].happy = sent.submission_id;
      await expect(page.getByRole("heading", { name: x.thanks })).toBeVisible();
      await expect(page.getByText(x.thanksBody)).toBeVisible();
      expect(quiet).toEqual([]);
    });

    test("an upset one is asked what happened, skips a section and is promised a call", async ({ page }) => {
      const f = built[lang];
      const w = WORDS[lang];
      await page.setViewportSize({ width: 375, height: 740 });
      await page.goto(`/public/form/${f.token}`);
      await fillDetails(page, lang, { email: people[lang].upset, ...x.upset });
      await answerOn(page, lang, "rating", f.f(x.rate), 1);
      await answerOn(page, lang, "long_text", f.f(x.wrong), x.complaint);
      // changing their mind hides the follow-up, changing back keeps what they wrote
      await answerOn(page, lang, "rating", f.f(x.rate), 4);
      await expect(page.getByText(x.wrong)).toHaveCount(0);
      await answerOn(page, lang, "rating", f.f(x.rate), 1);
      await expect(card(page, f.f(x.wrong)).getByRole("textbox")).toHaveValue(x.complaint);
      await expectNoSidewaysScroll(page, "the public form on a phone");

      await page.getByRole("button", { name: w.next, exact: true }).click();
      await expect(page.getByRole("heading", { name: x.s3 })).toBeVisible();
      await page.getByRole("button", { name: w.previous, exact: true }).click();
      await expect(page.getByRole("heading", { name: x.s1 })).toBeVisible();
      await page.getByRole("button", { name: w.next, exact: true }).click();
      // digits as an Arabic keyboard types them
      await answerOn(page, lang, "phone_number", f.f(x.phone), lang === "ar" ? "٠١٠٠١٢٣٤٥٦٧" : "01001234567");
      const sent = await submitPublic(page, lang);
      responses[lang].upset = sent.submission_id;
      await expect(page.getByRole("heading", { name: x.sorry })).toBeVisible();
      await expect(page.getByText(x.sorryBody)).toBeVisible();
      await expectNoSidewaysScroll(page, "the ending on a phone");
    });
  });

  test.describe(`results, in ${lang}`, () => {
    test.use({ storageState: ADMIN });
    const r = M[lang].results;
    const s = M[lang].submissions;

    test("the overview counts both, with their scores and satisfaction", async ({ page }) => {
      const quiet = complaints(page);
      await speak(page, lang);
      const f = built[lang];
      await page.goto(`/form/${f.id}/results`);
      await expect(page.getByRole("region", { name: r.responses, exact: true })).toContainText("2");
      await expect(page.getByRole("region", { name: r.completionRate, exact: true })).toContainText("100%");
      // 100 and 20
      await expect(page.getByRole("region", { name: r.averageScore, exact: true })).toContainText("60");
      await expect(page.getByRole("region", { name: "CSAT", exact: true })).toContainText("50%");
      // the questions in the order respondents meet them
      const headings = page.getByRole("heading", { level: 3 });
      await expect(headings).toHaveText([x.rate, x.wrong, x.helpful, x.phone].map((q, i) => `${i + 1}. ${q}`));
      await expect(page.getByRole("region", { name: x.wrong })).toContainText(x.complaint);
      await expect(page.getByRole("region", { name: x.helpful })).toContainText(x.options[0]);
      expect(quiet).toEqual([]);
    });

    test("each response shows its path, score, grade and verdict", async ({ page }) => {
      await speak(page, lang);
      const f = built[lang];
      await page.goto(`/submissions/${responses[lang].happy}`);
      await expect(page.getByText(x.good, { exact: true })).toBeVisible();
      await expect(page.getByText(s.scoring.passed, { exact: true }).first()).toBeVisible();
      // the breakdown names the sections
      await expect(page.getByRole("listitem").filter({ hasText: x.s1 })).toContainText("100");
      await expect(page.getByRole("listitem").filter({ hasText: x.s2 })).toContainText("100");
      await expect(page.getByText(s.skipped)).toHaveCount(2); // the follow-up and section 3

      await page.goto(`/submissions/${responses[lang].upset}`);
      await expect(page.getByText(x.bad, { exact: true })).toBeVisible();
      await expect(page.getByText(s.scoring.failed, { exact: true }).first()).toBeVisible();
      await expect(page.getByText(x.complaint)).toBeVisible();
      await expect(page.getByText("01001234567")).toBeVisible();
      await expect(page.getByText(s.skipped)).toHaveCount(1); // section 2

      const detail = await ok(await admin.get(`/submissions/${responses[lang].upset}/detail`));
      expect(detail.score).toBeCloseTo(20);
      expect(detail.scores).toMatchObject({ band: x.bad, passed: false, scored: true });
      expect(detail.answers).toEqual({ [f.f(x.rate)]: 1, [f.f(x.wrong)]: x.complaint, [f.f(x.phone)]: "01001234567" });
      expect(detail.contact).toMatchObject({ email: people[lang].upset, first_name: x.upset.first });
      const good = await ok(await admin.get(`/submissions/${responses[lang].happy}/detail`));
      expect(good.score).toBeCloseTo(100);
      expect(good.scores).toMatchObject({ band: x.good, passed: true });
    });

    test("the list, its filters and the export agree", async ({ page }) => {
      await speak(page, lang);
      const f = built[lang];
      await page.goto(`/form/${f.id}/submissions`);
      const row = (who: { first: string; last: string }) => page.getByRole("row", { name: new RegExp(`${who.first} ${who.last}`) });
      await expect(row(x.happy)).toContainText("100/100");
      await expect(row(x.upset)).toContainText("20/100");
      await page.getByLabel(r.filters.maxScore).fill("50");
      await expect(row(x.happy)).toHaveCount(0);
      await expect(row(x.upset)).toBeVisible();

      await page.goto(`/form/${f.id}/results`);
      const [csv] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: r.export.csv, exact: true }).click(),
      ]);
      const text = readFileSync((await csv.path())!, "utf8");
      const [head, ...rows] = text.trim().split(/\r?\n/);
      for (const q of [x.rate, x.wrong, x.helpful, x.phone]) expect(head).toContain(q);
      expect(head.indexOf(x.rate)).toBeLessThan(head.indexOf(x.wrong));
      expect(head.indexOf(x.wrong)).toBeLessThan(head.indexOf(x.helpful));
      expect(rows).toHaveLength(2);
      expect(text).toContain(x.complaint);
      // in Arabic the file's own words are Arabic too
      if (lang === "ar") expect(head.split(",").slice(0, 13).join(" ").replaceAll("UTC", "")).not.toMatch(/[A-Za-z]{3,}/);
    });
  });
}
