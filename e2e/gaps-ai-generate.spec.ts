import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import enBuilder from "../messages/en/builder.json";
import { ADMIN, AGENT, ok, signedInAs } from "./forms-e29";
import { uniqueName } from "./users";

// The AI form generator in the builder (/form/create): a description goes
// to POST /ai/forms/generate, the draft fills the builder, and saving it
// makes a real form. The AI call is answered by the test; the server side,
// with a stand-in provider, is e2e/gaps-ai-generate-curl.sh.

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000, storageState: ADMIN });

const A = enBuilder.ai;

// what the API answers: the shape POST /forms takes
const DRAFT = {
  name: "Delivery survey",
  description: "Drafted by AI",
  type: "questionnaire",
  submitter_type: ["customer"],
  assigned_to_units: null,
  settings: { time_limit_minutes: null, max_attempts: null, results_revealed: false },
  sections: [
    { id: 1, title: "Your order", description: null, order: 0, score_weight: 1, next_section_id: null },
    { id: 2, title: "Follow-up", description: null, order: 1, score_weight: 1, next_section_id: null },
  ],
  fields: [
    { question: "Was your order late?", type: "boolean", is_required: true, order: 0, section_id: 1, score_weight: 0 },
    { question: "Rate the driver", type: "rating", is_required: false, order: 1, section_id: 1, score_weight: 0 },
    { question: "What happened?", type: "long_text", is_required: true, order: 2, section_id: 2, score_weight: 0 },
  ],
};

let admin: APIRequestContext;
const saved: number[] = [];

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
});

test.afterAll(async () => {
  for (const id of saved) await admin.delete(`/forms/${id}`);
  await admin?.dispose();
});

/** Every text box's value on the page (question texts live in inputs, not in text). */
async function boxValues(page: Page): Promise<string[]> {
  return page.$$eval("input, textarea", (els) => els.map((e) => (e as HTMLInputElement).value));
}

async function openPanel(page: Page) {
  await page.goto("/form/create");
  await page.getByRole("button", { name: A.title }).click();
  await expect(page.getByPlaceholder(A.promptPlaceholder)).toBeVisible();
}

test("a description becomes a draft in the builder, and saving it makes the form", async ({ page }) => {
  let sent: unknown = null;
  await page.route("**/ai/forms/generate", async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(DRAFT) });
  });
  await openPanel(page);

  const generate = page.getByRole("button", { name: A.generate });
  await expect(generate).toBeDisabled(); // nothing described yet
  await page.getByPlaceholder(A.promptPlaceholder).fill("A survey about our delivery service");
  await page.locator("label", { hasText: A.formType }).locator("select").selectOption("questionnaire");
  await page.getByPlaceholder(A.languagePlaceholder).fill("English");
  await page.locator("label", { hasText: A.maxQuestions }).locator("input").fill("3");
  await generate.click();

  await expect(page.getByText(enBuilder.aiDraftLoaded)).toBeVisible();
  expect(sent).toEqual({ prompt: "A survey about our delivery service", type: "questionnaire", language: "English", max_questions: 3 });
  const values = await boxValues(page);
  for (const text of ["Delivery survey", "Your order", "Follow-up", "Was your order late?", "Rate the driver", "What happened?"]) {
    expect(values, `the builder shows "${text}"`).toContain(text);
  }

  // saved under a name the cleanup finds
  const name = uniqueName();
  await page.getByLabel(enBuilder.untitled, { exact: true }).fill(name);
  await page.getByRole("button", { name: enBuilder.saveForm, exact: true }).click();
  await page.waitForURL(/\/form\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  saved.push(id);
  const form = await ok(await admin.get(`/forms/${id}`));
  expect(form.name).toBe(name);
  expect(form.sections).toHaveLength(2);
  expect(form.fields.map((f: { question: string }) => f.question)).toEqual(["Was your order late?", "Rate the driver", "What happened?"]);
});

test("the AI being down or failing is said in the panel, and the builder keeps its work", async ({ page }) => {
  let answer = { status: 503, body: { error: "ai_unavailable", detail: "The AI service is unavailable right now." } };
  await page.route("**/ai/forms/generate", (route) =>
    route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) })
  );
  await openPanel(page);
  await page.getByLabel(enBuilder.untitled, { exact: true }).fill("Kept title");
  await page.getByPlaceholder(A.promptPlaceholder).fill("A survey about our delivery service");
  const generate = page.getByRole("button", { name: A.generate });

  await generate.click();
  const panel = page.locator("section", { has: page.getByRole("button", { name: A.title }) });
  await expect(panel.getByText(A.unavailable.replace("{message}", "The AI service is unavailable right now."))).toBeVisible();

  answer = { status: 502, body: { error: "ai_generation_failed", detail: "The AI couldn't produce a valid result." } };
  await generate.click();
  await expect(panel.getByText(A.generationFailed.replace("{message}", "The AI couldn't produce a valid result."))).toBeVisible();

  expect(await page.getByLabel(enBuilder.untitled, { exact: true }).inputValue()).toBe("Kept title");
});

test("someone who can't create forms is refused by the API", async () => {
  // the agent has forms:read only
  const agent = await signedInAs(AGENT);
  const res = await agent.post("/ai/forms/generate", { data: { prompt: "A delivery survey" } });
  expect(res.status()).toBe(403);
  await agent.dispose();
});
