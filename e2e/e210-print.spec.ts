import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import arPrint from "../messages/ar/print.json";
import enPrint from "../messages/en/print.json";
import { ADMIN, AGENT, FormShelf, ok, signedInAs, speak, type Lang, type MadeForm } from "./forms-e29";

// E2.10 T2.10.22: printing a blank form and a filled response, in English and
// Arabic (right to left). The browser prints the page; "Save as PDF" gives
// the PDF. The tests look at the page as it prints (print media) and have
// Chromium make the PDF itself.

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000, storageState: ADMIN });

const P = { en: enPrint, ar: arPrint };
const Q = {
  pick: "Which colour is the sky?",
  why: "Why that colour?",
  likes: "Which seasons do you like?",
  rate: "How sure are you?",
  grid: "Rate each part",
  essay: "Explain in your own words",
  files: "Attach a drawing",
  ar: "ما رأيك في الخدمة؟",
};
const KEY = "Rayleigh scattering";

let admin: APIRequestContext;
let agent: APIRequestContext;
let shelf: FormShelf;

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  agent = await signedInAs(AGENT);
  shelf = new FormShelf(admin);
});

test.afterAll(async () => {
  await shelf?.clear();
  await admin?.dispose();
  await agent?.dispose();
});

/** Every kind of answer area, a rule, two sections, an Arabic question and an answer key. */
async function paperForm(): Promise<MadeForm> {
  const pick = `pick${Date.now() % 100000}`;
  return shelf.make({
    type: "exam",
    submitter_type: ["employee"],
    settings: { max_attempts: 5 },
    sections: [
      { id: 1, title: "Part one", order: 0 },
      { id: 2, title: "Part two", order: 1 },
    ],
    fields: [
      { key: pick, question: Q.pick, type: "single_choice", options: ["Blue", "Green"], right_answer: "Blue", score_weight: 1, section_id: 1, order: 0, is_required: true },
      { question: Q.why, type: "text", right_answer: KEY, score_weight: 1, section_id: 1, order: 1,
        visible_if: { "==": [{ var: `q.${pick}` }, "Blue"] } },
      { question: Q.likes, type: "multi_choice", options: ["Spring", "Winter"], section_id: 1, order: 2 },
      { question: Q.rate, type: "scale", options: ["Not at all", "Fully"], config: { min: 1, max: 5 }, section_id: 2, order: 3 },
      { question: Q.grid, type: "choice_grid", config: { rows: ["Start", "End"], columns: ["Good", "Bad"] }, section_id: 2, order: 4 },
      { question: Q.essay, type: "long_text", score_weight: 2, section_id: 2, order: 5 },
      { question: Q.files, type: "file", section_id: 2, order: 6 },
      { question: Q.ar, type: "single_choice", options: ["ممتازة", "سيئة"], section_id: 2, order: 7 },
    ],
  });
}

async function printed(page: Page, lang: Lang, url: string) {
  if (lang === "ar") await speak(page, lang);
  await page.goto(url);
  await expect(page.getByRole("button", { name: P[lang].print })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  // what the paper gets: no sidebar, no buttons
  await expect(page.getByRole("button", { name: P[lang].print })).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
  const pdf = await page.pdf({ format: "A4" });
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  expect(pages).toBeGreaterThanOrEqual(1);
  await test.info().attach(`${lang}.pdf`, { body: pdf, contentType: "application/pdf" });
  return pages;
}

for (const lang of ["en", "ar"] as Lang[]) {
  test.describe(lang === "ar" ? "in Arabic" : "in English", () => {
    test.use({ locale: lang === "ar" ? "ar-EG" : "en-US" });

    test("a blank form prints every question with room to answer, and no answer key", async ({ page }) => {
      const form = await paperForm();
      await printed(page, lang, `/form/${form.id}/print`);

      await expect(page.getByRole("heading", { level: 1, name: form.name })).toBeVisible();
      await expect(page.getByText(`${P[lang].name}:`)).toBeVisible();
      await expect(page.getByRole("heading", { name: "Part one" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Part two" })).toBeVisible();
      // numbered in order, across the sections
      const order = [Q.pick, Q.why, Q.likes, Q.rate, Q.grid, Q.essay, Q.files, Q.ar];
      for (const [i, q] of order.entries()) {
        await expect(page.getByTestId(`print-question-${form.f(q)}`)).toContainText(`${i + 1}. ${q}`);
      }
      // a question a rule shows says so; paper can't hide it
      await expect(page.getByTestId(`print-question-${form.f(Q.why)}`)).toContainText(P[lang].onlyIf);
      await expect(page.getByTestId(`print-question-${form.f(Q.pick)}`)).toContainText(P[lang].chooseOne);
      await expect(page.getByTestId(`print-question-${form.f(Q.likes)}`)).toContainText(P[lang].chooseAny);
      await expect(page.getByTestId(`print-question-${form.f(Q.rate)}`)).toContainText("Not at all");
      await expect(page.getByTestId(`print-question-${form.f(Q.grid)}`).getByRole("table")).toContainText("Start");
      await expect(page.getByTestId(`print-question-${form.f(Q.files)}`)).toContainText(P[lang].attach);
      await expect(page.getByTestId(`print-question-${form.f(Q.ar)}`)).toContainText("ممتازة");
      // the exam's key stays off the paper
      await expect(page.getByText(KEY)).toHaveCount(0);
    });

    test("a filled response prints the answers on its path, and leaves the rest out", async ({ page }) => {
      const form = await paperForm();
      const started = await ok(await agent.post("/submissions/start", { data: { form_id: form.id } }), 201);
      await ok(await agent.post(`/submissions/${started.id}/submit`, {
        data: {
          answers: {
            // Green: the follow-up isn't shown, so its answer isn't kept
            [form.f(Q.pick)]: "Green",
            [form.f(Q.why)]: "never asked",
            [form.f(Q.likes)]: "Spring,Winter",
            [form.f(Q.essay)]: "Light bounces off the air",
            [form.f(Q.ar)]: "ممتازة",
          },
        },
      }));
      await printed(page, lang, `/submissions/${started.id}/print`);

      await expect(page.getByText(P[lang].response.replace("{id}", String(started.id)))).toBeVisible();
      await expect(page.getByTestId(`print-answer-${form.f(Q.pick)}`)).toContainText(`1. ${Q.pick}`);
      await expect(page.getByTestId(`print-answer-${form.f(Q.pick)}`)).toContainText("Green");
      await expect(page.getByTestId(`print-answer-${form.f(Q.why)}`)).toHaveCount(0);
      await expect(page.getByText("never asked")).toHaveCount(0);
      // the next question is number 2: numbers follow what was asked
      await expect(page.getByTestId(`print-answer-${form.f(Q.likes)}`)).toContainText(`2. ${Q.likes}`);
      await expect(page.getByTestId(`print-answer-${form.f(Q.essay)}`)).toContainText("Light bounces off the air");
      await expect(page.getByTestId(`print-answer-${form.f(Q.ar)}`)).toContainText("ممتازة");
    });
  });
}

test.describe("in the dark theme", () => {
  test.use({ colorScheme: "dark" });

  test("prints dark text on white paper", async ({ page }) => {
    const form = await paperForm();
    await page.goto(`/form/${form.id}/print`);
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.emulateMedia({ media: "print" });
    const h1 = page.getByRole("heading", { level: 1 });
    // --foreground 222 47% 11% and --background 0 0% 100%, as in the light theme
    await expect(h1).toHaveCSS("color", "rgb(15, 23, 41)");
    await expect(page.locator("article")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  });
});

test.describe("someone who may not read the response", () => {
  test.use({ storageState: AGENT });

  test("gets nothing to print", async ({ page }) => {
    const form = await shelf.make({
      submitter_type: ["employee"],
      fields: [{ question: "Secret plans?", type: "text", order: 0 }],
    });
    const started = await ok(await admin.post("/submissions/start", { data: { form_id: form.id } }), 201);
    await ok(await admin.post(`/submissions/${started.id}/submit`, { data: { answers: { [form.f("Secret plans?")]: "the admin's answer" } } }));
    await page.goto(`/submissions/${started.id}/print`);
    await expect(page.getByText(enPrint.loadFailed).first()).toBeVisible();
    await expect(page.getByText("the admin's answer")).toHaveCount(0);
  });
});
