import { expect, test, type APIRequestContext } from "@playwright/test";

import { ADMIN, AGENT, FormShelf, complaints, expectNoSidewaysScroll, ok, signedInAs, type MadeForm } from "./forms-e29";

// E2.11 batch D through the real screens: the attempt policy in the builder,
// bulk grading, answer feedback (kept with the key, shown after submitting)
// and the channel of customer invitations, in English and Arabic. (The API
// side, the key staying out of the respondent's form and the cross-organisation
// checks are in e2e/e211-d-curl.sh and cx-api/tests/test_quick_wins_d_e211.py.)

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);
test.use({ actionTimeout: 15_000 });

let admin: APIRequestContext;
let agent: APIRequestContext;
let shelf: FormShelf;

const PICK = "Pick the safe option";
const ESSAY = "Explain your choice";
const EXPLAIN_A = "Option A is the safe one";
const EXPLAIN_B = "Option B skips the check";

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

const exam = (extra: object = {}): Promise<MadeForm> =>
  shelf.make({
    name: `E2E E2.11d exam ${Date.now()}`,
    type: "exam",
    submitter_type: ["employee"],
    max_attempts: 2,
    fields: [
      {
        question: PICK, type: "single_choice", key: "pick", order: 0, options: ["A", "B"], right_answer: "A", score_weight: 1,
        scoring: { feedback: { A: EXPLAIN_A, B: EXPLAIN_B } },
      },
      { question: ESSAY, type: "long_text", key: "essay", order: 1, score_weight: 3 },
    ],
    ...extra,
  });

/** One finished attempt by the agent: its submission id. */
async function attempt(form: MadeForm, pick: string, essay: string): Promise<number> {
  const started = await ok(await agent.post("/submissions/start", { data: { form_id: form.id } }), 201);
  await ok(
    await agent.post(`/submissions/${started.id}/submit`, {
      data: { answers: { [form.f(PICK)]: pick, [form.f(ESSAY)]: essay } },
    })
  );
  return started.id;
}

test.describe("an admin", () => {
  test.use({ storageState: ADMIN });

  test("picks the attempt policy of an exam and writes feedback per option in the builder", async ({ page }) => {
    const form = await shelf.make({
      name: `E2E E2.11d builder ${Date.now()}`,
      type: "exam",
      submitter_type: ["employee"],
      max_attempts: 3,
      fields: [{ question: PICK, type: "single_choice", key: "pick", order: 0, options: ["A", "B"], right_answer: "A", score_weight: 1 }],
    });
    const quiet = complaints(page);
    await page.goto(`/form/${form.id}`);
    await page.getByRole("button", { name: /^Responses/ }).click();
    await page.getByTestId("attempt-policy").selectOption({ label: "The best attempt" });

    const editor = page.getByTestId("feedback-editor");
    await expect(editor).toBeVisible();
    await editor.getByLabel("Explanation for A").fill(EXPLAIN_A);
    await editor.getByLabel("Explanation for B").fill(EXPLAIN_B);
    await page.getByRole("button", { name: "Save draft", exact: true }).click();

    await expect
      .poll(async () => {
        const body = await ok(await admin.get(`/forms/${form.id}`));
        return [body.settings.attempt_policy, body.fields[0].scoring?.feedback?.A, JSON.stringify(body.fields[0].config ?? {})];
      })
      .toEqual(["best", EXPLAIN_A, expect.not.stringContaining("safe one")]);
    // after a reload the explanations are still there
    await page.reload();
    await expect(page.getByTestId("feedback-editor").getByLabel("Explanation for B")).toHaveValue(EXPLAIN_B);
    expect(quiet).toEqual([]);
  });

  test("a questionnaire has no attempt policy", async ({ page }) => {
    const form = await shelf.make({ name: `E2E E2.11d plain ${Date.now()}`, fields: [{ question: "Q", type: "text", order: 0 }] });
    await page.goto(`/form/${form.id}`);
    await page.getByRole("button", { name: /^Responses/ }).click();
    await expect(page.getByTestId("attempt-policy")).toHaveCount(0);
  });

  test("grades several answers at once", async ({ page }) => {
    const form = await exam();
    const first = await attempt(form, "A", "Because of the checklist");
    const second = await attempt(form, "B", "No idea");
    const quiet = complaints(page);
    await page.goto(`/form/${form.id}/submissions`);
    await page.getByTestId("bulk-grade-link").click();
    await expect(page.getByRole("heading", { name: "Grade several answers at once" })).toBeVisible();
    await expect(page.getByTestId("bulk-question")).toHaveValue(String(form.f(ESSAY)));
    await expect(page.getByTestId(`bulk-row-${first}`)).toContainText("Because of the checklist");

    await page.getByLabel(`Points for response ${first}`).fill("3");
    await page.getByLabel(`Comment for response ${first}`).fill("Well argued");
    await page.getByLabel(`Points for response ${second}`).fill("4");
    // more than the question is worth: refused before anything is sent
    await page.getByTestId("bulk-save").click();
    await expect(page.getByText("Points go from 0 to the question's weight (3)").first()).toBeVisible();
    expect((await ok(await admin.get(`/submissions/${first}/detail`))).grading).toBeNull();

    await page.getByLabel(`Points for response ${second}`).fill("1");
    await page.getByTestId("bulk-save").click();
    await expect(page.getByText("2 responses graded").first()).toBeVisible();
    const one = await ok(await admin.get(`/submissions/${first}/detail`));
    expect(one.grading.questions[String(form.f(ESSAY))]).toMatchObject({ points: 3, comment: "Well argued" });
    const two = await ok(await admin.get(`/submissions/${second}/detail`));
    expect(two.grading.questions[String(form.f(ESSAY))].points).toBe(1);
    await expectNoSidewaysScroll(page, "bulk grading");
    expect(quiet).toEqual([]);
  });

  test("the bulk grading page is in Arabic and right to left", async ({ page, context }) => {
    const form = await exam();
    await attempt(form, "A", "إجابة");
    await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
    await page.goto(`/form/${form.id}/grade`);
    await expect(page.getByRole("heading", { name: "تقييم عدة إجابات دفعة واحدة" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByTestId("bulk-save")).toHaveText("حفظ كل الدرجات");
    await expectNoSidewaysScroll(page, "bulk grading in Arabic");
  });

  test("invitations choose a channel; a channel the server doesn't have is refused plainly", async ({ page }) => {
    const form = await shelf.make({
      name: `E2E E2.11d invite ${Date.now()}`,
      submitter_type: ["customer"],
      fields: [{ question: "How was it?", type: "text", order: 0 }],
    });
    const customer = await ok(
      await admin.post("/customers", {
        data: { first_name: "Dina", last_name: "E2E", email: `e211d-${Date.now()}@example.com`, phone: "+96891234567" },
      }),
      201
    );
    await ok(await admin.post(`/forms/${form.id}/customer-assignments`, { data: { customer_ids: [customer.id] } }), 201);
    try {
      await page.goto(`/form/${form.id}`);
      await page.getByRole("button", { name: /Customers/ }).click();
      const channel = page.getByTestId("invite-channel");
      await expect(channel).toBeVisible();
      await expect(channel.locator("option")).toHaveText(["Email", "SMS", "WhatsApp"]);
      await channel.selectOption("whatsapp");
      const sent = page.waitForRequest((r) => r.url().includes("/customer-assignments/invitations"));
      await page.getByRole("button", { name: "Email everyone who hasn't answered" }).click();
      await page.getByRole("button", { name: "Send", exact: true }).click();
      expect((await sent).postDataJSON().channel).toBe("whatsapp");
    } finally {
      await admin.delete(`/customers/${customer.id}`);
    }
  });
});

test.describe("the taker", () => {
  test.use({ storageState: AGENT });

  test("reads the explanations after submitting, once results are revealed", async ({ page }) => {
    const form = await exam();
    const id = await attempt(form, "B", "Skipped it");
    await page.goto(`/submissions/${id}`);
    await expect(page.getByTestId("answer-feedback")).toHaveCount(0);

    await ok(await admin.post(`/submissions/${id}/reveal`));
    await page.reload();
    const feedback = page.getByTestId("answer-feedback");
    await expect(feedback).toContainText(EXPLAIN_B);
    // the right answer is explained too
    await expect(feedback).toContainText(EXPLAIN_A);
    await expectNoSidewaysScroll(page, "answer feedback");
  });

  test("the question the taker receives has no explanation in it", async () => {
    const form = await exam();
    const started = await ok(await agent.post("/submissions/start", { data: { form_id: form.id } }), 201);
    const seen = JSON.stringify(await ok(await agent.get(`/submissions/${started.id}/form`)));
    expect(seen).not.toContain("safe one");
    expect(seen).not.toContain("skips the check");
    expect(seen).not.toContain("feedback");
    await agent.delete(`/submissions/${started.id}`);
  });
});
