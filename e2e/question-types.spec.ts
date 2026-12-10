import { expect, request, test, type APIRequestContext } from "@playwright/test";

import { API_URL, USERS, uniqueName } from "./users";

// E2.1: question types through the real screens. An admin builds NPS and
// Likert questions in the builder; a customer answers every new type on the
// public link (a phone-sized page too); the form's colours reach the page;
// staff read the answers on the response page.
// Needs cx-api on the seeded database (`python scripts.py db:seed`).

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let api: APIRequestContext; // Acme's org admin
let form: { id: number; public_token: string; ids: number[] };
let submissionId: number;
const formName = uniqueName();
const email = `${formName.replace(/\W+/g, "-").toLowerCase()}@example.com`;

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: API_URL, storageState: USERS.orgAdmin.storage });
  const res = await api.post("/forms", {
    data: {
      name: formName,
      type: "questionnaire",
      submitter_type: ["customer"],
      settings: { theme: { primary_color: "#B91C1C" } },
      fields: [
        { question: "Before you start", type: "heading", help_text: "Two minutes, promise.", order: 0 },
        { question: "How likely are you to recommend us?", type: "nps", is_required: true, order: 1 },
        { question: "Rate the staff", type: "rating", config: { levels: 5 }, order: 2 },
        { question: "Which branch?", type: "dropdown", options: ["North", "South"], order: 3 },
        { question: "How was it?", type: "choice_grid", config: { rows: ["Food", "Price"], columns: ["Bad", "OK", "Good"] }, is_required: true, order: 4 },
        { question: "When did you arrive?", type: "time", order: 5 },
        { question: "How much did you spend?", type: "currency", config: { currency: "EGP" }, order: 6 },
        { question: "Anything else?", type: "long_text", order: 7 },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const created = await res.json();
  form = {
    id: created.id,
    public_token: created.public_token,
    ids: [...created.fields].sort((a: { order: number }, b: { order: number }) => a.order - b.order).map((f: { id: number }) => f.id),
  };
});

// Forms with responses can't be deleted: archive it and revoke its link.
test.afterAll(async () => {
  // a few calls to a remote database, while other specs load it too
  test.setTimeout(120_000);
  if (form) {
    await api.post(`/forms/${form.id}/deactivate`);
    await api.delete(`/forms/${form.id}/public-token`);
    await api.patch(`/forms/${form.id}`, { data: { is_archived: true } });
  }
  await api.dispose();
});

test.describe("organisation admin", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("builds NPS and Likert questions in the builder", async ({ page }) => {
    const name = uniqueName();
    await page.goto("/form/create");
    await page.getByLabel("Untitled form").fill(name);

    const question = page.getByLabel("Question", { exact: true });
    await question.first().fill("Would you recommend us?");
    await page.getByRole("button", { name: "Single choice" }).first().click();
    await page.getByRole("button", { name: "Net Promoter Score" }).click();
    await expect(page.getByText("9–10 count as promoters")).toBeVisible();

    await page.getByRole("button", { name: "Add question" }).click();
    await question.nth(1).fill("Do you agree?");
    await page.getByRole("button", { name: "Single choice" }).last().click();
    await page.getByRole("button", { name: "Likert grid" }).click();
    await expect(page.getByLabel("Statement 1")).toHaveValue("Statement 1");
    await page.getByLabel("Statement 1").fill("The branch was clean");

    const created = page.waitForResponse((r) => r.url().endsWith("/forms") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save form" }).click();
    const res = await created;
    expect(res.status(), await res.text()).toBe(201);
    const body = await res.json();
    const nps = body.fields.find((f: { type: string }) => f.type === "nps");
    const likert = body.fields.find((f: { type: string }) => f.type === "likert");
    expect(nps.question).toBe("Would you recommend us?");
    expect(likert.config.rows).toEqual(["The branch was clean"]);
    expect(likert.config.columns).toEqual(["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"]);
    await page.waitForURL(`**/form/${body.id}`);
  });

  test("uploads a cover and a picture block that a customer then sees", async ({ page, browser }) => {
    await page.goto("/form/create");
    await page.getByLabel("Untitled form").fill(uniqueName());
    await page.getByRole("button", { name: "Customer" }).click();

    // a real picture, made by the browser, sent to the storage provider
    const png = Buffer.from(
      await page.evaluate(async () => {
        const c = document.createElement("canvas");
        c.width = 400;
        c.height = 240;
        const ctx = c.getContext("2d")!;
        ctx.fillStyle = "#0f766e";
        ctx.fillRect(0, 0, 400, 240);
        ctx.fillStyle = "#fbbf24";
        ctx.fillRect(40, 40, 160, 120);
        const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), "image/png"));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let s = "";
        for (const b of bytes) s += String.fromCharCode(b);
        return btoa(s);
      }),
      "base64"
    );
    const pictureInputs = page.locator('input[type="file"][accept="image/png,image/jpeg,image/webp"]');

    // the cover, in Appearance
    await page.getByRole("button", { name: "Appearance" }).click();
    const coverDone = page.waitForResponse((r) => /\/files\/\d+\/complete$/.test(r.url()));
    await pictureInputs.first().setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: png });
    expect((await coverDone).status()).toBe(200);

    // the first question becomes a picture block
    await page.getByRole("button", { name: "Single choice" }).first().click();
    await page.getByRole("button", { name: "Image", exact: true }).click();
    const blockDone = page.waitForResponse((r) => /\/files\/\d+\/complete$/.test(r.url()));
    // inputs: cover, background, then the block's picture
    await pictureInputs.nth(2).setInputFiles({ name: "menu.png", mimeType: "image/png", buffer: png });
    expect((await blockDone).status()).toBe(200);
    await page.getByRole("button", { name: "Add question" }).click();
    await page.getByLabel("Question", { exact: true }).last().fill("Did you like it?");

    const created = page.waitForResponse((r) => r.url().endsWith("/forms") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save form" }).click();
    const res = await created;
    expect(res.status(), await res.text()).toBe(201);
    const body = await res.json();
    const cover = body.settings.theme.cover.file_id;
    const block = body.fields.find((f: { type: string }) => f.type === "image").config.image.file_id;
    expect(Object.keys(body.media).sort()).toEqual([String(cover), String(block)].sort());

    // a signed-out customer: both pictures load from storage
    const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const pub = await visitor.newPage();
    await pub.goto(`/public/form/${body.public_token}`);
    await expect(pub.getByText("Did you like it?")).toBeVisible();
    const images = pub.locator("img");
    await expect(images).toHaveCount(2);
    for (const img of await images.all()) {
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
    }
    await visitor.close();

    // tidy: no responses, so the form can go (its pictures go with it)
    expect((await api.post(`/forms/${body.id}/deactivate`)).status()).toBe(200);
    expect((await api.delete(`/forms/${body.id}`)).status()).toBe(204);
  });

  test("a grid without rows can't be saved", async ({ page }) => {
    await page.goto("/form/create");
    await page.getByLabel("Untitled form").fill(uniqueName());
    await page.getByLabel("Question", { exact: true }).first().fill("Grid");
    await page.getByRole("button", { name: "Single choice" }).first().click();
    await page.getByRole("button", { name: "Choice grid" }).click();
    await page.getByLabel("Row 1").fill("");
    let posted = false;
    page.on("request", (r) => {
      if (r.url().endsWith("/forms") && r.method() === "POST") posted = true;
    });
    await page.getByRole("button", { name: "Save form" }).click();
    await expect(page.getByText('"Grid" needs at least one row, and no empty ones.')).toBeVisible();
    expect(posted).toBe(false);
  });
});

test.describe("customer, not signed in", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("answers every new type on the public link", async ({ page }) => {
    await page.goto(`/public/form/${form.public_token}`);
    await expect(page.getByRole("heading", { name: formName })).toBeVisible();
    // the heading block is shown, not numbered, and takes no answer
    await expect(page.getByRole("heading", { name: "Before you start" })).toBeVisible();
    await expect(page.getByText("1. How likely are you to recommend us?")).toBeVisible();

    // the form's own colour on its buttons
    const submit = page.getByRole("button", { name: "Submit" });
    // (#B91C1C goes through HSL, so allow a point of rounding)
    const [r, g, b] = (await submit.evaluate((el) => getComputedStyle(el).backgroundColor)).match(/\d+/g)!.map(Number);
    expect(Math.abs(r - 185) <= 2 && Math.abs(g - 28) <= 2 && Math.abs(b - 28) <= 2, `got rgb(${r}, ${g}, ${b})`).toBe(true);

    await page.getByLabel("Email").fill(email);
    await page.getByLabel("First name").fill("Nora");
    await page.getByLabel("Last name").fill("Types");

    // a required grid needs every row
    await page.getByRole("radiogroup").first().getByText("9", { exact: true }).click();
    await page.getByLabel("Food: Good").check();
    await submit.click();
    await expect(page.getByText("Please answer: How was it?")).toBeVisible();

    await page.getByLabel("Price: OK").check();
    await page.getByLabel("4 stars").check();
    // inside the form: the page header has its own language picker
    await page.locator("form").getByRole("combobox").selectOption("South");
    await page.locator('input[type="time"]').fill("09:30");
    await page.locator('input[type="number"]').fill("250.75");
    await page.locator("textarea").fill("Lovely.");

    const sent = page.waitForResponse((r) => r.url().endsWith("/submit"));
    await submit.click();
    const res = await sent;
    expect(res.status(), await res.text()).toBe(201);
    submissionId = (await res.json()).submission_id;
    await expect(page.getByRole("heading", { name: "Submitted" })).toBeVisible();
  });

  test("the grid scrolls sideways on a phone", async ({ browser }) => {
    const phone = await browser.newContext({ viewport: { width: 360, height: 740 }, storageState: { cookies: [], origins: [] } });
    // the generated name has one long word: the header wraps it on a phone
    const page = await phone.newPage();
    await page.goto(`/public/form/${form.public_token}`);
    await expect(page.getByLabel("Food: Good")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, "the page itself doesn't scroll sideways").toBeLessThanOrEqual(1);
    // the grid scrolls inside its own box and stays within its card
    const box = await page.getByLabel("Food: Good").evaluate((input) => {
      const scroller = input.closest("table")!.parentElement!;
      const card = scroller.closest(".rounded-lg")!;
      return {
        scrolls: scroller.scrollWidth > scroller.clientWidth,
        inside: scroller.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1,
      };
    });
    expect(box).toEqual({ scrolls: true, inside: true });
    await phone.close();
  });
});

test.describe("organisation admin, afterwards", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("reads the answers on the response page and in the summary", async ({ page }) => {
    await page.goto(`/submissions/${submissionId}`);
    await expect(page.getByText("Promoter")).toBeVisible();
    await expect(page.getByLabel("4 of 5 stars")).toBeVisible();
    await expect(page.getByText("EGP 250.75")).toBeVisible();
    await expect(page.getByText("Food")).toBeVisible();

    const res = await api.post("/results/summary", { data: { form_id: form.id } });
    expect(res.status(), await res.text()).toBe(200);
    const summary = await res.json();
    const nps = summary.questions.find((q: { type: string }) => q.type === "nps");
    expect(nps.nps).toEqual({ promoters: 1, passives: 0, detractors: 0, score: 100 });
    const grid = summary.questions.find((q: { type: string }) => q.type === "choice_grid");
    expect(grid.grid).toEqual([
      { row: "Food", counts: { Bad: 0, OK: 0, Good: 1 } },
      { row: "Price", counts: { Bad: 0, OK: 1, Good: 0 } },
    ]);
  });
});
