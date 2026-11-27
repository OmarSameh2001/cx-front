import { expect, request, test, type APIRequestContext } from "@playwright/test";

import { API_URL, USERS, uniqueName } from "./users";

// E2.3: form logic through the real screens. An admin sets up "show only
// if" in the builder and it comes back after a reload; a customer sees a
// follow-up appear and disappear as they answer, and a high score routes
// them past a section (the page offers Submit instead of Next).
// Needs cx-api on the seeded database with migration e3f4a5b6c7d8 applied.

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let api: APIRequestContext; // Acme's org admin
const forms: number[] = [];
let flat: { token: string };
let routed: { token: string };

const HAPPY = "a".repeat(31) + "1";
const NPS = "b".repeat(31) + "1";

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: API_URL, storageState: USERS.orgAdmin.storage });
  const make = async (data: object) => {
    const res = await api.post("/forms", { data: { type: "questionnaire", submitter_type: ["customer"], ...data } });
    expect(res.status(), await res.text()).toBe(201);
    const body = await res.json();
    forms.push(body.id);
    return { token: body.public_token as string };
  };
  flat = await make({
    name: uniqueName(),
    fields: [
      { key: HAPPY, question: "Were you happy with your visit?", type: "boolean", is_required: true, order: 0 },
      {
        question: "What went wrong?", type: "text", is_required: true, order: 1,
        visible_if: { and: [{ and: [{ "==": [{ var: `q.${HAPPY}` }, false] }] }] },
      },
      { question: "Anything else?", type: "text", order: 2 },
    ],
  });
  routed = await make({
    name: uniqueName(),
    sections: [
      { id: 1, title: "Your score", order: 0, routes: [{ when: { ">=": [{ var: `q.${NPS}` }, 9] }, to: "end" }] },
      { id: 2, title: "Help us improve", order: 1 },
    ],
    fields: [
      { key: NPS, question: "Would you recommend us?", type: "nps", is_required: true, section_id: 1, order: 0 },
      { question: "What would make it a 9?", type: "text", section_id: 2, order: 0 },
    ],
  });
});

// Forms with responses can't be deleted: archive them and revoke their links.
test.afterAll(async () => {
  test.setTimeout(120_000);
  for (const id of forms) {
    await api.post(`/forms/${id}/deactivate`);
    await api.delete(`/forms/${id}/public-token`);
    await api.patch(`/forms/${id}`, { data: { is_archived: true } });
  }
  await api.dispose();
});

test.describe("organisation admin", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("shows a question only for an answer, and it survives a reload", async ({ page }) => {
    await page.goto("/form/create");
    await page.getByLabel("Untitled form").fill(uniqueName());
    const question = page.getByLabel("Question", { exact: true });
    await question.first().fill("Were you happy?");
    await page.getByRole("button", { name: "Single choice" }).first().click();
    await page.getByRole("button", { name: "Yes / No" }).click();

    await page.getByRole("button", { name: "Add question" }).click();
    await question.nth(1).fill("What went wrong?");
    await page.getByRole("button", { name: "Show only if…" }).click();
    // the question before is picked, asked about "is Yes": make it "is No"
    const condition = page.getByLabel("Condition", { exact: true });
    await expect(condition).toHaveValue("yes");
    await condition.selectOption("no");

    const created = page.waitForResponse((r) => r.url().endsWith("/forms") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save form" }).click();
    const res = await created;
    expect(res.status(), await res.text()).toBe(201);
    const body = await res.json();
    forms.push(body.id);
    const [happy, why] = [...body.fields].sort((a: { order: number }, b: { order: number }) => a.order - b.order);
    expect(why.visible_if).toEqual({ and: [{ and: [{ "==": [{ var: `q.${happy.key}` }, false] }] }] });

    await page.waitForURL(`**/form/${body.id}`);
    await page.reload();
    await expect(page.getByLabel("Question", { exact: true }).nth(1)).toHaveValue("What went wrong?");
    // a question with a rule shows it even when it isn't the one being edited
    await expect(page.getByText("Show this question only if…")).toBeVisible();
    await expect(page.getByLabel("Condition", { exact: true })).toHaveValue("no");
  });
});

test.describe("customer, not signed in", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("a follow-up shows only for the answer that asks for it", async ({ page }) => {
    await page.goto(`/public/form/${flat.token}`);
    await expect(page.getByText("1. Were you happy with your visit?")).toBeVisible();
    await expect(page.getByText("What went wrong?")).toHaveCount(0);
    // numbering skips the hidden question
    await expect(page.getByText("2. Anything else?")).toBeVisible();

    await page.getByRole("radio", { name: "No" }).check();
    await expect(page.getByText("2. What went wrong?")).toBeVisible();
    await expect(page.getByText("3. Anything else?")).toBeVisible();

    await page.getByRole("radio", { name: "Yes" }).check();
    await expect(page.getByText("What went wrong?")).toHaveCount(0);

    await page.getByLabel("Email").fill(`${uniqueName().replace(/\W+/g, "-").toLowerCase()}@example.com`);
    await page.getByLabel("First name").fill("Nora");
    await page.getByLabel("Last name").fill("Logic");
    const sent = page.waitForResponse((r) => r.url().endsWith("/submit") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Submit" }).click();
    expect((await sent).status()).toBe(201);
  });

  test("a high score goes straight to the end", async ({ page }) => {
    await page.goto(`/public/form/${routed.token}`);
    await page.getByLabel("Email").fill(`${uniqueName().replace(/\W+/g, "-").toLowerCase()}@example.com`);
    await page.getByLabel("First name").fill("Omar");
    await page.getByLabel("Last name").fill("Route");

    await page.getByRole("radiogroup").first().getByText("5", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Next" })).toBeVisible();
    await page.getByRole("radiogroup").first().getByText("10", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Next" })).toHaveCount(0);

    const sent = page.waitForResponse((r) => r.url().endsWith("/submit") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Submit" }).click();
    expect((await sent).status()).toBe(201);
  });
});
