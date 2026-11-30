import { readFileSync } from "node:fs";

import { expect, request, test, type APIRequestContext } from "@playwright/test";

import { API_URL, USERS, uniqueName } from "./users";

// E2.6 and E2.7 in the browser: QR codes, emailing personal links, question
// tags in the builder, the results page with its metrics, charts, filters
// and export, and the submissions and single response pages. Needs cx-api on
// the seeded database with migration b3c4d5e6f7a8 applied; Playwright starts
// it with EMAIL_PROVIDERS=log, so no email leaves (a reused API needs the
// same: never run this against a real email provider).

test.describe.configure({ mode: "serial" });
test.use({ storageState: USERS.orgAdmin.storage });

const run = Date.now();
const name = uniqueName();
let api: APIRequestContext;
let branch: number;
let form: { id: number; token: string; nps: number; scale: number; text: number };
let customer: number;
let opened: number;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok(res: Awaited<ReturnType<APIRequestContext["get"]>>, status = 200): Promise<any> {
  expect(res.status(), await res.text()).toBe(status);
  return res.json();
}

async function answer(who: string, nps: number, scale: number, text: string, prefill?: string) {
  // its own address: public submits are limited per IP, and the other specs' count too
  const anyone = await request.newContext({ baseURL: API_URL, extraHTTPHeaders: { "X-Forwarded-For": "198.51.100.26" } });
  const started = (await ok(await anyone.get(`/public/forms/${form.token}`))).started;
  const res = await ok(
    await anyone.post(`/public/forms/${form.token}/submit`, {
      data: {
        customer: { email: `e2e-${who}-${run}@example.com`, first_name: who, last_name: `Res ${run}` },
        answers: { [form.nps]: nps, [form.scale]: scale, [form.text]: text },
        prefill,
        started,
      },
    }),
    201
  );
  await anyone.dispose();
  return res.submission_id as number;
}

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: API_URL, storageState: USERS.orgAdmin.storage });
  const me = (await ok(await api.get("/auth/session"))).user;
  branch = (
    await ok(
      await api.post("/units", {
        data: { name: `E2E branch ${run}`, organisation_id: me.organisation_id, type: "branch", parent_unit_id: me.unit_id },
      }),
      201
    )
  ).id;
  const created = await ok(
    await api.post("/forms", {
      data: {
        name,
        type: "questionnaire",
        submitter_type: ["customer"],
        settings: { captcha: false },
        scoring: { enabled: true },
        fields: [
          { question: "Recommend us?", type: "nps", order: 0, tags: ["nps"] },
          { question: "Satisfied?", type: "scale", order: 1, config: { min: 1, max: 5 }, tags: ["csat"], score_weight: 1 },
          { question: "Anything else?", type: "long_text", order: 2 },
        ],
      },
    }),
    201
  );
  form = {
    id: created.id,
    token: created.public_token,
    nps: created.fields[0].id,
    scale: created.fields[1].id,
    text: created.fields[2].id,
  };
  customer = (
    await ok(
      await api.post("/customers", { data: { first_name: "Mona", last_name: `Inv ${run}`, email: `e2e-inv-${run}@example.com` } }),
      201
    )
  ).id;
  const link = await ok(await api.post(`/forms/${form.id}/prefill-links`, { data: { subject_unit_id: branch } }), 201);
  opened = await answer("ann", 10, 5, "Lovely staff", link.token);
  await answer("ben", 3, 1, "=1+1");
});

test.afterAll(async () => {
  if (form) {
    await api.post(`/forms/${form.id}/deactivate`);
    await api.delete(`/forms/${form.id}/public-token`);
    await api.patch(`/forms/${form.id}`, { data: { is_archived: true } });
  }
  if (customer) await api.delete(`/customers/${customer}`);
  // a response is about it, so it can't be deleted
  if (branch) await api.patch(`/units/${branch}`, { data: { is_active: false } });
  await api.dispose();
});

test("the results show the headline numbers, the metrics and a chart per question", async ({ page }) => {
  await page.goto(`/form/${form.id}`);
  await page.getByRole("link", { name: "Results", exact: true }).click();
  await expect(page.getByRole("heading", { name: `${name} — Results` })).toBeVisible();
  await expect(page.getByRole("region", { name: "Responses" })).toContainText("2");
  await expect(page.getByRole("region", { name: "Completion rate" })).toContainText("100%");
  await expect(page.getByRole("region", { name: "NPS" })).toContainText("1 promoters · 0 passives · 1 detractors");
  await expect(page.getByRole("region", { name: "CSAT" })).toContainText("50%");
  await expect(page.getByRole("region", { name: "Recommend us?" })).toContainText("Promoters");
  await expect(page.getByRole("region", { name: "Satisfied?" }).getByRole("listitem")).toHaveCount(5);
  await expect(page.getByRole("region", { name: "Anything else?" })).toContainText("Lovely staff");
});

test("the filters narrow the results and go along to the submissions", async ({ page }) => {
  await page.goto(`/form/${form.id}/results`);
  await page.getByRole("combobox", { name: "Branch", exact: true }).selectOption({ label: `E2E branch ${run}` });
  await expect(page.getByRole("region", { name: "NPS" })).toContainText("1 promoters · 0 passives · 0 detractors");
  await page.getByRole("link", { name: "View submissions" }).click();
  await expect(page).toHaveURL(new RegExp(`/form/${form.id}/submissions\\?branch=${branch}`));
  await expect(page.getByText("1 response", { exact: true })).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(`ann Res ${run}`) });
  await expect(row).toContainText(`E2E branch ${run}`);
  await expect(row).toContainText("100/100");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByText("2 responses", { exact: true })).toBeVisible();
  await page.getByLabel("Score to").fill("30");
  await expect(page.getByText("1 response", { exact: true })).toBeVisible();
  await page.getByLabel("Score from").fill("50");
  await expect(page.getByText("The lowest score is above the highest one.")).toBeVisible();
});

test("the responses export as CSV and Excel", async ({ page }) => {
  await page.goto(`/form/${form.id}/results`);
  const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV" }).click()]);
  expect(csv.suggestedFilename()).toBe(`results-form-${form.id}.csv`);
  const text = readFileSync((await csv.path())!, "utf8");
  expect(text).toContain("Lovely staff");
  expect(text).toContain("'=1+1"); // never a formula
  await expect(page.getByText("Responses exported").first()).toBeVisible();
  const [xlsx] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Excel" }).click()]);
  expect(xlsx.suggestedFilename()).toBe(`results-form-${form.id}.xlsx`);
});

test("one response says who answered, about where, and leads back to the form", async ({ page }) => {
  await page.goto(`/submissions/${opened}`);
  await expect(page.getByText(name)).toBeVisible();
  await expect(page.getByText(`Respondent: ann Res ${run}`)).toBeVisible();
  await expect(page.getByRole("link", { name: `e2e-ann-${run}@example.com` })).toBeVisible();
  await expect(page.getByText(`About: E2E branch ${run}`)).toBeVisible();
  await page.getByRole("link", { name: "Back to the form's submissions" }).click();
  await expect(page).toHaveURL(new RegExp(`/form/${form.id}/submissions`));
});

test("the results read right to left in Arabic, and fit a phone", async ({ browser }) => {
  const context = await browser.newContext({ storageState: USERS.orgAdmin.storage, viewport: { width: 390, height: 844 } });
  await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
  const page = await context.newPage();
  await page.goto(`/form/${form.id}/results`);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("region", { name: "نسبة الإكمال" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Recommend us?" })).toContainText("مروّجون");
  // nothing pushes the page sideways
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await context.close();
});

test("links have QR codes to download", async ({ page }) => {
  await page.goto(`/form/${form.id}`);
  await page.getByRole("button", { name: "QR code" }).click();
  await expect(page.getByRole("img", { name: "QR code of the link" })).toBeVisible();
  const [png] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "PNG" }).click()]);
  expect(png.suggestedFilename()).toBe(`form-${form.id}-qr.png`);
  expect(readFileSync((await png.path())!).subarray(1, 4).toString()).toBe("PNG");
  const [svg] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "SVG" }).click()]);
  expect(readFileSync((await svg.path())!, "utf8")).toContain("<svg");
  await page.getByRole("button", { name: "Hide QR code" }).click();

  await page.getByRole("button", { name: "Prefilled link" }).click();
  await page.getByRole("button", { name: "Make link" }).click();
  await page.getByRole("button", { name: "QR code" }).first().click();
  await expect(page.getByRole("img", { name: "QR code of the link" })).toBeVisible();
});

test("assigned customers are emailed their links", async ({ page }) => {
  await ok(await api.post(`/forms/${form.id}/customer-assignments`, { data: { customer_ids: [customer] } }), 201);
  await page.goto(`/form/${form.id}`);
  await page.getByRole("button", { name: "Customers" }).click();
  await page.getByLabel("Your note (optional)").fill("We value your visit");
  await page.getByRole("button", { name: "Email everyone who hasn't answered" }).click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("1 email is on the way.")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Sending…" })).toBeVisible();
  await page.getByRole("button", { name: "Remind" }).click();
  await expect(page.getByText("They answered, or were emailed in the last day.")).toBeVisible();

  // opening the personal link shows on the list
  const items = (await ok(await api.get(`/forms/${form.id}/customer-assignments`))).items;
  const anyone = await request.newContext({ baseURL: API_URL });
  await ok(await anyone.get(`/public/forms/${form.token}?invite=${encodeURIComponent(items[0].invite_token)}`));
  await anyone.dispose();
  await page.reload();
  await page.getByRole("button", { name: "Customers" }).click();
  await expect(page.getByRole("cell", { name: /Opened/ })).toBeVisible();
});

test("questions are tagged in the builder", async ({ page }) => {
  await ok(await api.post(`/forms/${form.id}/deactivate`));
  await page.goto(`/form/${form.id}`);
  await page.locator('input[value="Anything else?"]').click();
  const add = page.getByLabel("Add a tag").last();
  await add.fill("Staff Notes");
  await add.press("Enter");
  await expect(page.getByRole("button", { name: "Remove tag staff notes" })).toBeVisible();
  await page.getByRole("button", { name: "Save form" }).click();
  await expect(page.getByText("Form saved")).toBeVisible();
  const saved = await ok(await api.get(`/forms/${form.id}`));
  expect(saved.fields.find((f: { id: number }) => f.id === form.text).tags).toEqual(["staff notes"]);
  expect(saved.fields.find((f: { id: number }) => f.id === form.nps).tags).toEqual(["nps"]);

  // published: the results offer it, for the answers already in too
  await ok(await api.post(`/forms/${form.id}/activate`));
  await page.goto(`/form/${form.id}/results`);
  await page.getByRole("combobox", { name: "Tag", exact: true }).selectOption("staff notes");
  await expect(page.getByRole("region", { name: "Anything else?" })).toContainText("Lovely staff");
  await expect(page.getByRole("region", { name: "Satisfied?" })).toHaveCount(0);
});
