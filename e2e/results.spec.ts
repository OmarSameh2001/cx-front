import { expect, request, test, type APIRequestContext } from "@playwright/test";

import { API_URL, PASSWORD, USERS, uniqueName } from "./users";

// E1.6: answers given through the real screens (a customer on the public
// link, an employee on the exam page) become one row per answer, and the
// results API aggregates them, scoped to the caller's organisation and units.
// Needs cx-api on the seeded database (`python scripts.py db:seed`), with
// the E1.6 migration applied.

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

const Q = { choice: "How was your visit?", scale: "Rate the staff", multi: "What mattered?", yesNo: "Would you come back?" };

let admin: APIRequestContext; // Acme's org admin (Headquarters): the form's creator
let form: { id: number; public_token: string; keys: string[] };
let customerSubmission: number;
let adminUnit: number;
const formName = uniqueName();
const email = `${formName.replace(/\W+/g, "-").toLowerCase()}@example.com`;

type Row = Record<string, unknown>;
async function results(api: APIRequestContext, body: object): Promise<{ rows: Row[]; scope: string; truncated: boolean }> {
  const res = await api.post("/results/query", { data: { form_id: form.id, ...body } });
  expect(res.status(), await res.text()).toBe(200);
  return res.json();
}

test.beforeAll(async () => {
  admin = await request.newContext({ baseURL: API_URL, storageState: USERS.orgAdmin.storage });
  adminUnit = (await (await admin.get("/auth/me")).json()).unit_id;
  const res = await admin.post("/forms", {
    data: {
      name: formName,
      type: "questionnaire",
      submitter_type: ["customer", "employee"],
      // scored (E2.4), so answers get points
      scoring: { enabled: true },
      fields: [
        { question: Q.choice, type: "single_choice", options: ["Good", "Bad"], right_answer: "Good", score_weight: 2, is_required: true, order: 0 },
        { question: Q.scale, type: "scale", order: 1 },
        { question: Q.multi, type: "multi_choice", options: ["Price", "Speed", "Staff"], order: 2 },
        { question: Q.yesNo, type: "boolean", order: 3 },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const created = await res.json();
  form = { id: created.id, public_token: created.public_token, keys: created.fields.map((f: { key: string }) => f.key) };
});

// Forms with responses can't be deleted: archive it and revoke its link.
test.afterAll(async () => {
  if (form) {
    await admin.post(`/forms/${form.id}/deactivate`);
    await admin.delete(`/forms/${form.id}/public-token`);
    await admin.patch(`/forms/${form.id}`, { data: { is_archived: true } });
  }
  await admin.dispose();
});

test.describe("customer, not signed in", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("answers every question on the public link", async ({ page }) => {
    await page.goto(`/public/form/${form.public_token}`);
    await expect(page.getByRole("heading", { name: formName })).toBeVisible();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("First name").fill("Res");
    await page.getByLabel("Last name").fill("Ults");
    await page.getByRole("radio", { name: "Good", exact: true }).check();
    await page.getByRole("radio", { name: "4", exact: true }).check();
    await page.getByRole("checkbox", { name: "Price" }).check();
    await page.getByRole("checkbox", { name: "Staff" }).check();
    await page.getByRole("radio", { name: "Yes", exact: true }).check();

    const submit = page.waitForResponse((r) => r.url().endsWith("/submit"));
    await page.getByRole("button", { name: "Submit" }).click();
    const res = await submit;
    expect(res.status()).toBe(201);
    customerSubmission = (await res.json()).submission_id;
    await expect(page.getByRole("heading", { name: "Submitted" })).toBeVisible();
  });
});

test.describe("organisation admin", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("answers on the exam page, skipping a question", async ({ page }) => {
    await page.goto(`/exam/${form.id}`);
    await expect(page.getByText(`1. ${Q.choice}`)).toBeVisible();
    await page.getByRole("radio", { name: "Bad", exact: true }).check();
    await page.getByRole("radio", { name: "2", exact: true }).check();
    await page.getByRole("radio", { name: "No", exact: true }).check();

    const submitted = page.waitForResponse((r) => /\/submissions\/\d+\/submit$/.test(r.url()));
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await page
      .locator("div.flex-col", { has: page.getByText(/^Submit (answers|with unanswered questions)\?$/) })
      .last()
      .getByRole("button", { name: "Submit", exact: true })
      .click();
    expect((await submitted).status()).toBe(200);
    await page.waitForURL(/\/submissions\/\d+$/);
  });

  test("the results count each answer under its question and option", async () => {
    const [choice, scale, multi, yesNo] = form.keys;

    const perQuestion = await results(admin, { measures: ["count", "submissions"] });
    expect(perQuestion.scope).toBe("organisation");
    const counts = Object.fromEntries(perQuestion.rows.map((r) => [r.question_key, r.count]));
    // the skipped multiple-choice question has no row for the admin's answer
    expect(counts).toEqual({ [choice]: 2, [scale]: 2, [multi]: 1, [yesNo]: 2 });

    const options = await results(admin, { filters: { question_keys: [choice] }, group_by: ["value"], measures: ["count", "score_percent"] });
    expect(options.rows).toEqual([
      { value: "Bad", count: 1, score_percent: 0 },
      { value: "Good", count: 1, score_percent: 100 },
    ]);

    const picked = await results(admin, { filters: { question_keys: [multi] }, group_by: ["value"], measures: ["count"] });
    expect(picked.rows).toEqual([{ value: "Price", count: 1 }, { value: "Staff", count: 1 }]);

    const ratings = await results(admin, { filters: { question_keys: [scale] }, group_by: [], measures: ["avg_number", "max_number"] });
    expect(ratings.rows).toEqual([{ avg_number: 3, max_number: 4 }]);

    // the admin's answer counts under their unit; the public link has none yet
    const byUnit = await results(admin, { filters: { question_keys: [choice] }, group_by: ["unit_id"], measures: ["count"] });
    expect(byUnit.rows).toEqual([{ unit_id: adminUnit, count: 1 }, { unit_id: null, count: 1 }]);
  });

  test("the customer's response shows its score breakdown", async ({ page }) => {
    const detail = await (await admin.get(`/submissions/${customerSubmission}/detail`)).json();
    expect(detail.score).toBe(100);
    expect(detail.scores.questions).toEqual([{ field_id: expect.any(Number), key: form.keys[0], score: 2, max: 2 }]);
    // and the response page still renders as before
    await page.goto(`/submissions/${customerSubmission}`);
    await expect(page.getByText(`1. ${Q.choice}`)).toBeVisible();
  });
});

test("a manager sees only their own units' results", async () => {
  // manager@acme.com reviews submissions in Engineering; the answers above
  // are from Headquarters (the admin) and a public link (no unit)
  const manager = await request.newContext({ baseURL: API_URL });
  const login = await manager.post("/auth/employee/login", { data: { email: "manager@acme.com", password: PASSWORD } });
  expect(login.status()).toBe(200);
  const scoped = await results(manager, {});
  expect(scoped.scope).toBe("units");
  expect(scoped.rows).toEqual([]);
  // asking for the admin's unit doesn't widen it
  expect((await results(manager, { filters: { unit_ids: [adminUnit] } })).rows).toEqual([]);
  await manager.dispose();
});
