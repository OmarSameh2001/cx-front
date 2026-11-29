import { expect, request, test, type APIRequestContext } from "@playwright/test";

import { API_URL, USERS, uniqueName } from "./users";

// E2.2 form settings in the browser: the builder's Responses panel saves
// them, and a public respondent sees what they change (anonymous mode, the
// progress bar, ending screens, save and finish later, changing a response,
// a closed form). Needs cx-api on the seeded database with migration
// d1e2f3a4b5c6 applied.

test.describe.configure({ mode: "serial" });

let api: APIRequestContext; // signed in as Acme's org admin
let form: { id: number; public_token: string };
const formName = uniqueName();

async function settings(data: Record<string, unknown>) {
  const res = await api.patch(`/forms/${form.id}`, { data: { settings: data } });
  expect(res.status(), await res.text()).toBe(200);
}

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: API_URL, storageState: USERS.orgAdmin.storage });
  const res = await api.post("/forms", {
    data: {
      name: formName,
      type: "questionnaire",
      submitter_type: ["customer"],
      // no robot check in tests, whatever the server has set up
      settings: { captcha: false },
      // scored (E2.4), so endings can follow the score
      scoring: { enabled: true },
      fields: [
        { question: "How was your visit?", type: "single_choice", options: ["Good", "Bad"], is_required: true, score_weight: 1, right_answer: "Good", order: 0 },
        { question: "Anything else?", type: "text", order: 1 },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const created = await res.json();
  form = { id: created.id, public_token: created.public_token };
});

test.afterAll(async () => {
  if (form) {
    await api.post(`/forms/${form.id}/deactivate`);
    await api.delete(`/forms/${form.id}/public-token`);
    await api.patch(`/forms/${form.id}`, { data: { is_archived: true } });
  }
  await api.dispose();
});

test.describe("organisation admin", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("sets the progress bar and an ending in the Responses panel", async ({ page }) => {
    // the editor is read-only while a form is on: turn it off to edit, as a person would
    expect((await api.post(`/forms/${form.id}/deactivate`)).status()).toBe(200);
    await page.goto(`/form/${form.id}`);
    await page.getByRole("button", { name: "Responses" }).click();
    await page.getByLabel("Show a progress bar").check();
    await page.getByRole("button", { name: "Add ending" }).click();
    await page.getByLabel("Ending title").fill("Thanks a lot");
    await page.getByLabel("Message (optional)").fill("We read every answer.");

    const saved = page.waitForResponse((r) => r.url().endsWith(`/forms/${form.id}`) && r.request().method() === "PATCH");
    await page.getByRole("button", { name: "Save form" }).click();
    expect((await saved).status()).toBe(200);

    const stored = await (await api.get(`/forms/${form.id}`)).json();
    expect(stored.settings.show_progress).toBe(true);
    expect(stored.settings.captcha).toBe(false); // untouched settings stay
    expect(stored.settings.endings).toEqual([
      expect.objectContaining({ title: "Thanks a lot", message: "We read every answer." }),
    ]);
    // back on (publishing the edit) for the respondents below
    expect((await api.post(`/forms/${form.id}/activate`)).status()).toBe(200);
  });
});

test.describe("respondent, not signed in", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("answers anonymously with a progress bar and sees the ending", async ({ page }) => {
    await settings({ anonymous: true, show_progress: true });
    await page.goto(`/public/form/${form.public_token}`);
    await expect(page.getByRole("heading", { name: formName })).toBeVisible();
    await expect(page.getByText("This form is anonymous")).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveCount(0);

    const bar = page.getByRole("progressbar");
    await expect(bar).toHaveAttribute("aria-valuenow", "0");
    await page.getByLabel("Good").check();
    await expect(bar).toHaveAttribute("aria-valuenow", "50");

    const submit = page.waitForResponse((r) => r.url().endsWith("/submit"));
    await page.getByRole("button", { name: "Submit" }).click();
    const res = await submit;
    expect(res.status()).toBe(201);
    expect(res.request().postDataJSON().customer).toBeNull();
    await expect(page.getByRole("heading", { name: "Thanks a lot" })).toBeVisible();
    await expect(page.getByText("We read every answer.")).toBeVisible();
  });

  test("saves, comes back with the resume link and finishes", async ({ page, context }) => {
    await settings({ anonymous: false, allow_resume: true });
    await page.goto(`/public/form/${form.public_token}`);
    await page.getByLabel("Email").fill("resume@example.com");
    await page.getByLabel("First name").fill("Rae");
    await page.getByLabel("Last name").fill("Zoom");
    await page.getByLabel("Bad").check();
    await page.getByRole("button", { name: "Save and finish later" }).click();
    const link = page.getByLabel("Your link");
    await expect(link).toBeVisible();
    const url = await link.inputValue();
    expect(url).toContain("?resume=");

    // a new tab, as if coming back another day
    const later = await context.newPage();
    await later.goto(url);
    await expect(later.getByLabel("Bad")).toBeChecked();
    await expect(later.getByLabel("First name")).toHaveValue("Rae");
    await later.getByLabel("Good").check();
    const submit = later.waitForResponse((r) => r.url().endsWith("/submit"));
    await later.getByRole("button", { name: "Submit" }).click();
    expect((await submit).status()).toBe(201);
    await expect(later.getByRole("heading", { name: "Thanks a lot" })).toBeVisible();
  });

  test("changes a response with its edit link", async ({ page }) => {
    await settings({ allow_resume: false, edit_window_minutes: 30 });
    await page.goto(`/public/form/${form.public_token}`);
    await page.getByLabel("Email").fill("edit@example.com");
    await page.getByLabel("First name").fill("Ed");
    await page.getByLabel("Last name").fill("It");
    await page.getByLabel("Bad").check();
    await page.getByRole("button", { name: "Submit" }).click();
    const link = page.getByLabel("Your link");
    await expect(link).toBeVisible();
    const url = await link.inputValue();
    expect(url).toContain("?edit=");

    await page.goto(url);
    await expect(page.getByText("You're changing a response you already sent.")).toBeVisible();
    await expect(page.getByLabel("Bad")).toBeChecked();
    await page.getByLabel("Good").check();
    const saved = page.waitForResponse((r) => r.url().includes("/responses/") && r.request().method() === "PUT");
    await page.getByRole("button", { name: "Save changes" }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Thanks a lot" })).toBeVisible();
  });

  test("sees the closed message outside the form's dates", async ({ page }) => {
    await settings({ edit_window_minutes: null, closes_at: "2026-01-01T00:00:00Z", closed_message: "See you next season" });
    await page.goto(`/public/form/${form.public_token}`);
    await expect(page.getByText("See you next season")).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit" })).toHaveCount(0);
  });
});
