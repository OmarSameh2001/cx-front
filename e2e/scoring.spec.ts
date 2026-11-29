import { expect, request, test, type APIRequestContext } from "@playwright/test";

import { API_URL, USERS, uniqueName } from "./users";

// E2.4: scoring through the real screens. An admin turns scoring on for a
// questionnaire and gives a rating reverse scoring; a reviewer grades an
// essay by hand, with a comment and an override; the respondent sees the
// comment but not the override's reason; and a form's responses are
// regraded from its editor.
// Needs cx-api on the seeded database with migration f4a5b6c7d8e9 applied.

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let admin: APIRequestContext; // Acme's org admin
let agent: APIRequestContext; // answers as an employee
const forms: number[] = [];
let survey: { id: number; essay: number; choice: number };
let attempt: number; // the agent's submission

test.beforeAll(async () => {
  admin = await request.newContext({ baseURL: API_URL, storageState: USERS.orgAdmin.storage });
  agent = await request.newContext({ baseURL: API_URL, storageState: USERS.agent.storage });
  const res = await admin.post("/forms", {
    data: {
      name: uniqueName(),
      type: "questionnaire",
      submitter_type: ["employee"],
      scoring: { enabled: true, pass_mark: 50, bands: [{ label: "Good", min_score: 50 }] },
      fields: [
        { question: "Did you follow the checklist?", type: "boolean", right_answer: "true", score_weight: 1, order: 0 },
        { question: "Describe the visit", type: "long_text", score_weight: 3, order: 1 },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const body = await res.json();
  forms.push(body.id);
  const byOrder = (n: number) => body.fields.find((f: { order: number }) => f.order === n).id as number;
  survey = { id: body.id, choice: byOrder(0), essay: byOrder(1) };

  const started = await agent.post("/submissions/start", { data: { form_id: survey.id } });
  expect(started.status(), await started.text()).toBe(201);
  attempt = (await started.json()).id;
  const sent = await agent.post(`/submissions/${attempt}/submit`, {
    data: { answers: { [survey.choice]: true, [survey.essay]: "Checked every room and the stock." } },
  });
  expect(sent.status(), await sent.text()).toBe(200);
});

// Forms with responses can't be deleted: archive them.
test.afterAll(async () => {
  test.setTimeout(120_000);
  for (const id of forms) {
    await admin.post(`/forms/${id}/deactivate`);
    await admin.patch(`/forms/${id}`, { data: { is_archived: true } });
  }
  await admin.dispose();
  await agent.dispose();
});

test.describe("organisation admin", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("turns scoring on and reverse-scores a rating, and it survives a reload", async ({ page }) => {
    await page.goto("/form/create");
    await page.getByLabel("Untitled form").fill(uniqueName());
    await page.getByLabel("Question", { exact: true }).first().fill("How hard was it to book?");
    await page.getByRole("button", { name: "Single choice" }).first().click();
    await page.getByRole("button", { name: "Star rating" }).click();
    // no grading until the form is scored
    await expect(page.getByText("Reverse scoring")).toHaveCount(0);

    await page.getByRole("button", { name: /^Scoring/ }).click();
    await page.getByLabel("Score this form").check();
    await page.getByLabel("Pass mark (0-100)").fill("60");
    await page.getByRole("button", { name: "Add band" }).click();
    await page.getByLabel("Label", { exact: true }).fill("Gold");
    await page.getByLabel("From score").fill("80");

    await page.getByLabel("Score weight").fill("2");
    await page.getByLabel("Reverse scoring").check();

    const created = page.waitForResponse((r) => r.url().endsWith("/forms") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save form" }).click();
    const res = await created;
    expect(res.status(), await res.text()).toBe(201);
    const body = await res.json();
    forms.push(body.id);
    expect(body.scoring).toMatchObject({ enabled: true, pass_mark: 60, bands: [{ label: "Gold", min_score: 80 }] });
    expect(body.fields[0]).toMatchObject({ score_weight: 2, scoring: { reverse: true } });

    await page.waitForURL(`**/form/${body.id}`);
    await page.reload();
    await expect(page.getByLabel("Reverse scoring")).toBeChecked();
    await page.getByRole("button", { name: /^Scoring/ }).click();
    await expect(page.getByLabel("Score this form")).toBeChecked();
    await expect(page.getByLabel("Pass mark (0-100)")).toHaveValue("60");
  });

  test("grades an essay by hand, with a comment and an override", async ({ page }) => {
    await page.goto(`/submissions/${attempt}`);
    await expect(page.getByText("Waiting for a grader", { exact: true })).toBeVisible();
    await expect(page.getByText(/1 answer is waiting for a grader/)).toBeVisible();

    const essay = page.locator("div.rounded-lg", { hasText: "Describe the visit" }).last();
    await essay.getByRole("spinbutton").fill("1.5");
    await essay.getByPlaceholder("Comment for the respondent (optional)").fill("Mention the fire exits too.");
    const saved = page.waitForResponse((r) => r.url().endsWith("/grading") && r.request().method() === "PUT");
    await page.getByRole("button", { name: "Save grading" }).click();
    expect((await saved).status()).toBe(200);
    // 1 of 1 and 1.5 of 3: 62.5
    await expect(page.getByText("62.5", { exact: true })).toBeVisible();
    await expect(page.getByText("Good", { exact: true })).toBeVisible();
    await expect(page.getByText("Passed", { exact: true }).first()).toBeVisible();

    await page.getByLabel("Override the total score").check();
    await page.getByLabel("Score (0-100)").fill("40");
    await page.getByLabel("Reason (required)").fill("Visit report was late");
    const overridden = page.waitForResponse((r) => r.url().endsWith("/grading") && r.request().method() === "PUT");
    await page.getByRole("button", { name: "Save grading" }).click();
    expect((await overridden).status()).toBe(200);
    await expect(page.getByText("40", { exact: true })).toBeVisible();
    await expect(page.getByText(/Set by a grader; the answers scored 62.5\. Reason: Visit report was late/)).toBeVisible();
    await expect(page.getByText("Not passed", { exact: true }).first()).toBeVisible();
  });

  // Submissions 1 and 4 (seeded exams) kept their pre-percentage scores
  // through the results backfill (E1.6): no breakdown, and nothing to grade.
  test("a score kept from older rules shows as it is, with no grading form", async ({ page }) => {
    const res = await admin.get("/submissions/1/detail");
    const detail = res.status() === 200 ? await res.json() : null;
    test.skip(!detail || detail.score == null || detail.scores != null, "submission 1 isn't a kept score here");
    expect(detail.can_grade).toBe(false);
    await page.goto("/submissions/1");
    await expect(page.getByText(`Score: ${detail.score}`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Save grading" })).toHaveCount(0);
    await expect(page.getByText("Waiting for a grader", { exact: true })).toHaveCount(0);
  });

  test("regrades a form's responses from its editor", async ({ page }) => {
    await page.goto(`/form/${survey.id}`);
    await page.getByRole("button", { name: "Regrade", exact: true }).click();
    await page.getByRole("button", { name: "Regrade all" }).click();
    await expect(page.getByText("Regrading every response with version 1.")).toBeVisible();
  });
});

test.describe("respondent", () => {
  test.use({ storageState: USERS.agent.storage });

  test("sees the grader's comment once results are revealed, never the override's reason", async ({ page }) => {
    await page.goto(`/submissions/${attempt}`);
    await expect(page.getByText("Results will be available once your reviewer publishes them.")).toBeVisible();
    await expect(page.getByText("Mention the fire exits too.")).toHaveCount(0);

    const revealed = await admin.post(`/submissions/${attempt}/reveal`);
    expect(revealed.status()).toBe(200);
    await page.reload();
    await expect(page.getByText("Mention the fire exits too.")).toBeVisible();
    await expect(page.getByText("Set by a grader; the answers scored 62.5.", { exact: true })).toBeVisible();
    await expect(page.getByText(/Visit report was late/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save grading" })).toHaveCount(0);
  });
});
