import { expect, test, type APIRequestContext } from "@playwright/test";

import {
  ADMIN, APP, FormShelf, card, complaints, emailFor, fillDetails, ok, signedInAs, speak, submitPublic, visitor, type MadeForm,
} from "./forms-e29";

// E2.11 batch A through the real screens: OMR with three decimals, hidden
// question numbers, an ending that sends the respondent on to another form,
// the embed code, moving a question to another section, points next to the
// percent in the results, and Hijri dates in Arabic. (The API side and the
// cross-organisation checks are in e2e/e211-a-curl.sh and
// cx-api/tests/test_quick_wins_a_e211.py.)

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000 });

let admin: APIRequestContext;
let shelf: FormShelf;
let follow: MadeForm;
let main: MadeForm;

const PRICE = "How much did you pay?";

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
  follow = await shelf.make({ name: `E2E E2.11 follow-up ${Date.now()}`, fields: [{ question: "Anything else?", type: "text", order: 0 }] });
  main = await shelf.make({
    name: `E2E E2.11 main ${Date.now()}`,
    fields: [{ question: PRICE, type: "currency", order: 0, is_required: true, config: { currency: "OMR" } }],
    settings: { endings: [{ id: 1, title: "Thanks a lot", next_form_id: follow.id }] },
  });
});

test.afterAll(async () => {
  await shelf?.clear();
  await admin?.dispose();
});

test.describe("a customer", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("sees numbers unless they are hidden, pays in OMR to three decimals and is sent on to the next form", async ({ page }) => {
    const quiet = complaints(page);
    await page.goto(`/public/form/${main.token}`);
    await expect(page.getByText(`1. ${PRICE}`)).toBeVisible();

    await ok(await admin.patch(`/forms/${main.id}`, { data: { settings: { hide_question_numbers: true } } }));
    await page.reload();
    await expect(page.getByText(PRICE)).toBeVisible();
    await expect(page.getByText(`1. ${PRICE}`)).toHaveCount(0);

    await fillDetails(page, "en", { email: emailFor("e211a"), first: "Omar", last: "Oman" });
    const amount = card(page, main.f(PRICE));
    await expect(amount.getByText("OMR", { exact: true })).toBeVisible();
    await expect(amount.locator("input")).toHaveAttribute("step", "0.001");
    // four decimals is one too many for the rial
    await amount.locator("input").fill("12.3456");
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(amount.getByText("Use at most 3 decimal places.")).toBeVisible();

    await amount.locator("input").fill("12.345");
    const sent = await submitPublic(page, "en");
    expect(sent.ending.next_form_token).toBe(follow.token);
    await expect(page.getByRole("heading", { name: "Thanks a lot" })).toBeVisible();
    const link = page.getByRole("link", { name: /Continue/ });
    await expect(link).toHaveAttribute("href", `/public/form/${follow.token}`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/public/form/${follow.token}$`));
    await expect(page.getByText("Anything else?")).toBeVisible();
    expect(quiet).toEqual([]);
  });
});

test.describe("an admin", () => {
  test.use({ storageState: ADMIN });

  test("copies the embed code, and moves a question to another section", async ({ page }) => {
    const sectioned = await shelf.make({
      name: `E2E E2.11 sections ${Date.now()}`,
      sections: [
        { id: 1, title: "First", order: 0 },
        { id: 2, title: "Second", order: 1 },
      ],
      fields: [
        { question: "Move me", type: "text", order: 0, section_id: 1 },
        { question: "Stay here", type: "text", order: 1, section_id: 2 },
      ],
    });
    await page.goto(`/form/${sectioned.id}`);

    const embed = page.getByTestId("embed-code");
    await expect(embed).toHaveValue(new RegExp(`^<iframe src="${APP}/public/form/${sectioned.token}" title="E2E E2.11 sections \\d+"`));
    await expect(embed).toHaveValue(/<\/iframe>$/);

    const pickers = page.getByLabel("Move to another section");
    await expect(pickers).toHaveCount(2);
    await pickers.first().selectOption({ label: "2. Second" });
    // both questions are in the second section now: the only place left to move to is the first
    await expect(pickers.first().locator("option")).toHaveText(["Move to…", "1. First"]);
    await expect(pickers.last().locator("option")).toHaveText(["Move to…", "1. First"]);

    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect.poll(async () => {
      const body = await ok(await admin.get(`/forms/${sectioned.id}`));
      return body.fields.map((f: { section_id: number }) => f.section_id);
    }).toEqual([2, 2]);
  });

  test("reads the score as percent or as points", async ({ page }) => {
    const scored = await shelf.make({
      name: `E2E E2.11 scored ${Date.now()}`,
      scoring: { enabled: true },
      fields: [
        { question: "Two plus two?", type: "single_choice", options: ["4", "5"], right_answer: "4", score_weight: 2, order: 0 },
        { question: "Two plus three?", type: "single_choice", options: ["4", "5"], right_answer: "5", score_weight: 2, order: 1 },
      ],
    });
    const visitorApi = await visitor();
    const res = await visitorApi.post(`/public/forms/${scored.token}/submit`, {
      data: {
        customer: { email: emailFor("e211a-score"), first_name: "Sam", last_name: "Score" },
        answers: { [scored.f("Two plus two?")]: "4", [scored.f("Two plus three?")]: "4" },
      },
    });
    await ok(res, 201);
    await visitorApi.dispose();

    await page.goto(`/form/${scored.id}/results`);
    const tile = page.getByRole("region", { name: "Average score" });
    await expect(tile).toContainText("50");
    await expect(tile).toContainText("/ 100");
    await tile.getByRole("button", { name: "Points", exact: true }).click();
    await expect(tile).toContainText("/ 4 points");
    await expect(tile.getByRole("button", { name: "Points", exact: true })).toHaveAttribute("aria-pressed", "true");
    await tile.getByRole("button", { name: "Percent", exact: true }).click();
    await expect(tile).toContainText("/ 100");
  });

  test("sees Hijri dates next to the Gregorian ones in Arabic, and only there", async ({ page }) => {
    const responded = await shelf.make({ name: `E2E E2.11 dates ${Date.now()}`, fields: [{ question: "Hello?", type: "text", order: 0 }] });
    const visitorApi = await visitor();
    await ok(
      await visitorApi.post(`/public/forms/${responded.token}/submit`, {
        data: { customer: { email: emailFor("e211a-date"), first_name: "Hana", last_name: "Date" }, answers: { [responded.f("Hello?")]: "Hi" } },
      }),
      201
    );
    await visitorApi.dispose();

    await page.goto(`/form/${responded.id}/submissions`);
    await expect(page.getByRole("table")).toContainText("Hana");
    expect(await page.getByRole("table").innerText()).not.toMatch(/14\d\d/);

    await speak(page, "ar");
    await page.reload();
    const table = page.getByRole("table");
    await expect(table).toContainText("Hana");
    // "(14 جمادى الآخرة 1448 هـ)": the Hijri date in brackets after the Gregorian one
    await expect(table).toContainText(/\([^)]*14\d\d[^)]*\)/);
  });
});
