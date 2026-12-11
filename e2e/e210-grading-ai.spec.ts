import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import arSubs from "../messages/ar/submissions.json";
import enSubs from "../messages/en/submissions.json";
import { ADMIN, AGENT, FormShelf, ok, signedInAs, speak, type Lang, type MadeForm } from "./forms-e29";

// E2.10 T2.10.25: AI grading assist on the response page. The grader asks
// for suggestions, accepts one, dismisses another, and saves; only what they
// accepted becomes their mark. The AI call is answered by the test (the
// server side, with a stand-in provider, is e2e/e210-grading-curl.sh).

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000, storageState: ADMIN });

const Q = { pick: "Pick A", essay: "Why is the sky blue?", short: "Name the gas" };
const T = { en: enSubs.grading, ar: arSubs.grading };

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

/** An exam the agent has taken: a choice marked by its key, two written answers for a grader. */
async function taken(): Promise<{ form: MadeForm; id: number }> {
  const form = await shelf.make({
    type: "exam",
    submitter_type: ["employee"],
    settings: { max_attempts: 3 },
    fields: [
      { question: Q.pick, type: "single_choice", options: ["A", "B"], right_answer: "A", score_weight: 1, order: 0 },
      { question: Q.essay, type: "long_text", score_weight: 3, order: 1 },
      { question: Q.short, type: "long_text", score_weight: 2, order: 2 },
    ],
  });
  const started = await ok(await agent.post("/submissions/start", { data: { form_id: form.id } }), 201);
  await ok(await agent.post(`/submissions/${started.id}/submit`, {
    data: { answers: { [form.f(Q.pick)]: "A", [form.f(Q.essay)]: "Light scatters in the air", [form.f(Q.short)]: "Air" } },
  }));
  return { form, id: started.id };
}

function questionCard(page: Page, question: string): Locator {
  return page
    .locator("div")
    .filter({ has: page.getByText(question, { exact: false }) })
    .filter({ has: page.getByRole("spinbutton") })
    .last();
}

async function suggestOn(page: Page, lang: Lang, form: MadeForm, id: number) {
  let sent: { field_ids?: number[] } | null = null;
  await page.route(`**/ai/submissions/${id}/grading-suggestions`, async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({
      json: {
        suggestions: [
          { field_id: form.f(Q.essay), points: 2, max_points: 3, reason: "Names scattering, not why blue." },
          { field_id: form.f(Q.short), points: null, max_points: 2, reason: "Too short to judge." },
        ],
      },
    });
  });
  await page.goto(`/submissions/${id}`);
  await page.getByRole("button", { name: T[lang].suggest }).click();
  await expect(page.getByTestId("grading-suggestion")).toHaveCount(2);
  // only the written answers without points, never the one marked by its key
  expect(sent!.field_ids!.sort()).toEqual([form.f(Q.essay), form.f(Q.short)].sort());
}

test("a grader accepts one suggestion, dismisses another, and saves", async ({ page }) => {
  const { form, id } = await taken();
  await suggestOn(page, "en", form, id);

  const essay = questionCard(page, Q.essay);
  await expect(essay.getByTestId("grading-suggestion")).toContainText("AI suggests 2 / 3");
  await expect(essay.getByTestId("grading-suggestion")).toContainText("Names scattering, not why blue.");
  const short = questionCard(page, Q.short);
  await expect(short.getByTestId("grading-suggestion")).toContainText(T.en.cantJudge);
  // nothing to accept when the AI couldn't judge
  await expect(short.getByRole("button", { name: T.en.accept })).toHaveCount(0);

  await essay.getByRole("button", { name: T.en.accept }).click();
  await expect(essay.getByRole("spinbutton")).toHaveValue("2");
  // the reason is for the grader: it isn't put in the respondent's comment
  await expect(essay.getByRole("textbox")).toHaveValue("");
  await short.getByRole("button", { name: T.en.dismiss }).click();
  await expect(page.getByTestId("grading-suggestion")).toHaveCount(0);

  // accepting saved nothing yet
  expect((await ok(await admin.get(`/submissions/${id}/detail`))).grading).toBeNull();
  const saved = page.waitForResponse((r) => r.url().endsWith(`/submissions/${id}/grading`) && r.request().method() === "PUT");
  await page.getByRole("button", { name: T.en.save }).click();
  expect((await saved).status()).toBe(200);

  const detail = await ok(await admin.get(`/submissions/${id}/detail`));
  expect(detail.grading.questions).toEqual({ [String(form.f(Q.essay))]: expect.objectContaining({ points: 2, comment: null }) });
  // 1 (key) + 2 of 3 (accepted); the dismissed one still waits for a grader
  expect(detail.score).toBeCloseTo((3 / 4) * 100, 5);
});

test("with points already entered, there's nothing to ask about", async ({ page }) => {
  const { form, id } = await taken();
  await ok(await admin.put(`/submissions/${id}/grading`, {
    data: { questions: { [form.f(Q.essay)]: { points: 1, comment: null }, [form.f(Q.short)]: { points: 2, comment: null } }, override: null },
  }));
  let asked = false;
  await page.route("**/grading-suggestions", (route) => {
    asked = true;
    return route.abort();
  });
  await page.goto(`/submissions/${id}`);
  await page.getByRole("button", { name: T.en.suggest }).click();
  await expect(page.getByText(T.en.suggestNone)).toBeVisible();
  expect(asked).toBe(false);
});

test.describe("in Arabic", () => {
  test.use({ locale: "ar-EG" });

  test("the suggestions read right to left", async ({ page }) => {
    const { form, id } = await taken();
    await speak(page, "ar");
    await suggestOn(page, "ar", form, id);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    const essay = questionCard(page, Q.essay);
    await expect(essay.getByTestId("grading-suggestion")).toContainText("يقترح الذكاء الاصطناعي 2 / 3");
    await essay.getByRole("button", { name: T.ar.accept }).click();
    await expect(essay.getByRole("spinbutton")).toHaveValue("2");
  });
});

test("not a reviewer: no grading, no AI button", async ({ browser }) => {
  const { id } = await taken();
  const context = await browser.newContext({ storageState: AGENT });
  const page = await context.newPage();
  await page.goto(`/submissions/${id}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: T.en.suggest })).toHaveCount(0);
  await context.close();
});
