import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import enBuilder from "../messages/en/builder.json";
import { ADMIN, AGENT, FormShelf, WORDS, answerOn, card, ok, signedInAs, speak, type Lang, type MadeForm } from "./forms-e29";

// E2.10 T2.10.23: branching in exams, through the real screens. An exam's
// question appears only when an earlier answer calls for it, and its
// sections follow routes: a right first answer skips the practice section.
// The score counts only the questions on the path taken, in English and in
// Arabic. The builder keeps an exam's rules and offers them on its questions.

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000, storageState: AGENT });

const Q = { sum: "Two and two?", why: "Why 3?", practice: "One and one?", last: "Ten minus one?" };
const S = { start: "Start", practice: "Practice", last: "Last part" };

let admin: APIRequestContext;
let shelf: FormShelf;

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
});

test.afterAll(async () => {
  await shelf?.clear();
  await admin?.dispose();
});

/** Start: 4 is right; answering 3 asks why. A right answer skips Practice. */
async function branchedExam(): Promise<MadeForm> {
  const sumKey = `sum${Date.now() % 100000}`;
  return shelf.make({
    type: "exam",
    submitter_type: ["employee"],
    settings: { time_limit_minutes: 10, max_attempts: 3 },
    sections: [
      { id: 1, title: S.start, order: 0, routes: [{ when: { "==": [{ var: `q.${sumKey}` }, "4"] }, to: 3 }] },
      { id: 2, title: S.practice, order: 1 },
      { id: 3, title: S.last, order: 2 },
    ],
    fields: [
      { key: sumKey, question: Q.sum, type: "single_choice", options: ["3", "4"], right_answer: "4", score_weight: 1, section_id: 1, order: 0 },
      { question: Q.why, type: "single_choice", options: ["Guess", "Rounding"], right_answer: "Rounding", score_weight: 1, section_id: 1, order: 1,
        visible_if: { "==": [{ var: `q.${sumKey}` }, "3"] } },
      { question: Q.practice, type: "single_choice", options: ["1", "2"], right_answer: "2", score_weight: 1, section_id: 2, order: 2 },
      { question: Q.last, type: "single_choice", options: ["8", "9"], right_answer: "9", score_weight: 1, section_id: 3, order: 3 },
    ],
  });
}

async function next(page: Page, lang: Lang) {
  await page.getByRole("button", { name: WORDS[lang].next, exact: true }).click();
}

async function submitOnPage(page: Page, lang: Lang) {
  await page.getByRole("button", { name: WORDS[lang].submit, exact: true }).click();
  const done = page.waitForResponse((r) => r.url().endsWith("/submit") && r.request().method() === "POST");
  await page.getByRole("alertdialog").getByRole("button", { name: WORDS[lang].submit, exact: true }).click();
  const res = await done;
  expect(res.status(), await res.text()).toBe(200);
  return res.json();
}

test("a right first answer skips the practice section, and only the path is scored", async ({ page }) => {
  const form = await branchedExam();
  await page.goto(`/exam/${form.id}`);
  await expect(page.getByRole("heading", { name: S.start })).toBeVisible();
  await expect(card(page, form.f(Q.why))).toHaveCount(0);

  // a wrong answer asks why; the right one takes the question away again
  await answerOn(page, "en", "single_choice", form.f(Q.sum), "3");
  await expect(card(page, form.f(Q.why))).toBeVisible();
  await answerOn(page, "en", "single_choice", form.f(Q.sum), "4");
  await expect(card(page, form.f(Q.why))).toHaveCount(0);

  await next(page, "en");
  await expect(page.getByRole("heading", { name: S.last })).toBeVisible();
  await expect(page.getByRole("heading", { name: S.practice })).toHaveCount(0);
  await answerOn(page, "en", "single_choice", form.f(Q.last), "9");
  const sent = await submitOnPage(page, "en");

  const detail = await ok(await admin.get(`/submissions/${sent.id}/detail`));
  expect(detail.answers).toEqual({ [form.f(Q.sum)]: "4", [form.f(Q.last)]: "9" });
  expect(detail.score).toBe(100);
  const skipped = detail.fields.filter((f: { skipped?: boolean }) => f.skipped).map((f: { question: string }) => f.question);
  expect(skipped.sort()).toEqual([Q.practice, Q.why].sort());
});

test.describe("in Arabic", () => {
  test.use({ locale: "ar-EG" });

  test("the long path asks why, goes through practice, and is scored on all it asked", async ({ page }) => {
    const form = await branchedExam();
    await speak(page, "ar");
    await page.goto(`/exam/${form.id}`);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await answerOn(page, "ar", "single_choice", form.f(Q.sum), "3");
    await answerOn(page, "ar", "single_choice", form.f(Q.why), "Rounding");
    await next(page, "ar");
    await expect(page.getByRole("heading", { name: S.practice })).toBeVisible();
    await answerOn(page, "ar", "single_choice", form.f(Q.practice), "2");
    await next(page, "ar");
    await expect(page.getByRole("heading", { name: S.last })).toBeVisible();
    await answerOn(page, "ar", "single_choice", form.f(Q.last), "8");
    const sent = await submitOnPage(page, "ar");

    const detail = await ok(await admin.get(`/submissions/${sent.id}/detail`));
    expect(Object.keys(detail.answers).length).toBe(4);
    // Start: 1 of 2 right = 50; Practice: 100; Last: 0; sections weigh the same
    expect(detail.score).toBe(50);
  });
});

test.describe("the builder", () => {
  test.use({ storageState: ADMIN });

  test("keeps an exam's rules and offers them on its questions", async ({ page }) => {
    const form = await branchedExam();
    await page.goto(`/form/${form.id}`);
    await expect(page.getByRole("textbox", { name: "Question" }).nth(1)).toHaveValue(Q.why);
    // the follow-up keeps its rule, and the first section can take more routes
    await expect(page.getByRole("button", { name: enBuilder.logic.removeShowIf })).toHaveCount(1);
    await expect(page.getByRole("button", { name: enBuilder.logic.addRoute }).first()).toBeVisible();
    const saved = await ok(await admin.get(`/forms/${form.id}`));
    expect(saved.sections[0].routes).toHaveLength(1);
    expect(saved.fields.find((f: { question: string }) => f.question === Q.why).visible_if).not.toBeNull();
  });
});
