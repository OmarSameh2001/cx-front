import { expect, test, type APIRequestContext } from "@playwright/test";

import arBuilder from "../messages/ar/builder.json";
import enBuilder from "../messages/en/builder.json";
import {
  ADMIN, FormShelf, complaints, emailFor, expectNoSidewaysScroll, ok, signedInAs, speak, visitor, type MadeForm,
} from "./forms-e29";

// T1.5.3 and T1.5.4 in the builder: a form that is on and already has
// responses is edited as a draft, published as the next version while people
// keep answering, compared with the one before, and put back. Responses keep
// the version they answered.

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000, storageState: ADMIN });

const B = { en: enBuilder, ar: arBuilder };
const b = enBuilder;
const fill = (text: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), text);

let admin: APIRequestContext;
let anyone: APIRequestContext;
let shelf: FormShelf;
let form: MadeForm;
let first: number;

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  anyone = await visitor();
  shelf = new FormShelf(admin);
  form = await shelf.make({
    fields: [{ question: "How was it?", type: "single_choice", options: ["Good", "Bad"], is_required: true, order: 0 }],
  });
  first = await respond({ [form.f("How was it?")]: "Good" });
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await shelf?.clear();
  await anyone?.dispose();
  await admin?.dispose();
});

async function respond(answers: object): Promise<number> {
  return (
    await ok(
      await anyone.post(`/public/forms/${form.token}/submit`, {
        data: { customer: { email: emailFor("versions"), first_name: "Vera", last_name: "Sion" }, answers },
      }),
      201
    )
  ).submission_id;
}
const served = async (): Promise<string[]> =>
  (await ok(await anyone.get(`/public/forms/${form.token}`))).fields
    .sort((x: { order: number }, y: { order: number }) => x.order - y.order)
    .map((f: { question: string }) => f.question);

test("a form with responses is edited while it's on, and only publishing changes what people get", async ({ page }) => {
  const quiet = complaints(page);
  await page.goto(`/form/${form.id}`);
  await expect(page.getByText(fill(b.publish.live, { number: 1 }))).toBeVisible();
  await expect(page.getByText(b.publish.responsesKeep)).toBeVisible();

  const question = page.locator(`input[aria-label="${b.question}"]`);
  await question.first().fill("How was your visit?");
  await page.getByRole("button", { name: b.addQuestion, exact: true }).click();
  await question.nth(1).fill("Would you come back?");
  const saved = page.waitForResponse((r) => r.url().endsWith(`/forms/${form.id}`) && r.request().method() === "PATCH");
  await page.getByRole("button", { name: b.saveDraft, exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText(b.publish.pending)).toBeVisible();
  expect(await served()).toEqual(["How was it?"]);
  // people go on answering the published version meanwhile
  await respond({ [form.f("How was it?")]: "Bad" });

  // published with an edit that was never saved by hand
  await question.nth(1).fill("Will you come back?");
  const published = page.waitForResponse((r) => r.url().endsWith("/publish"));
  await page.getByRole("button", { name: b.publish.button, exact: true }).click();
  expect((await published).status()).toBe(200);
  await expect(page.getByText(fill(b.publish.live, { number: 2 }))).toBeVisible();
  expect(await served()).toEqual(["How was your visit?", "Will you come back?"]);
  // nothing left to publish says so without an error
  await page.getByRole("button", { name: b.publish.button, exact: true }).click();
  await expect(page.getByText(b.publish.done).first()).toBeVisible();
  expect((await ok(await admin.get(`/forms/${form.id}`))).current_version.number).toBe(2);
  expect(quiet).toEqual([]);
});

test("the versions list says what each one changed and how many answered it", async ({ page }) => {
  for (const lang of ["en", "ar"] as const) {
    const v = B[lang].versions;
    await speak(page, lang);
    const quiet = complaints(page);
    await page.goto(`/form/${form.id}`);
    await page.getByRole("button", { name: new RegExp(`^${v.title}`) }).click();
    const row = (n: number) => page.getByRole("listitem").filter({ hasText: fill(v.version, { number: n }) });
    await expect(row(2)).toContainText(v.current);
    await expect(row(1)).toContainText(lang === "en" ? "2 responses" : "ردان");
    await row(2).getByRole("button", { name: v.changes }).click();
    const change = (mark: string, label: string) =>
      row(2).getByRole("listitem").filter({ hasText: mark }).filter({ hasText: label });
    await expect(change(v.added, "Will you come back?")).toBeVisible();
    await expect(change(v.changed, "How was your visit?")).toContainText(v.attr.question);
    await page.setViewportSize({ width: 320, height: 740 });
    await expectNoSidewaysScroll(page, `versions at 320px (${lang})`);
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(quiet).toEqual([]);
  }
});

test("an older version comes back as a draft, and as the next version once published", async ({ page }) => {
  const v = b.versions;
  await page.goto(`/form/${form.id}`);
  await page.getByRole("button", { name: new RegExp(`^${v.title}`) }).click();
  await page.getByRole("listitem").filter({ hasText: fill(v.version, { number: 1 }) }).getByRole("button", { name: v.restore }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: v.restore }).click();
  await expect(page.getByText(fill(v.restored, { number: 1 }))).toBeVisible();
  await expect(page.locator(`input[aria-label="${b.question}"]`)).toHaveCount(1);
  await expect(page.locator(`input[aria-label="${b.question}"]`)).toHaveValue("How was it?");
  expect(await served()).toEqual(["How was your visit?", "Will you come back?"]);
  await page.getByRole("button", { name: b.publish.button, exact: true }).click();
  await expect(page.getByText(fill(b.publish.live, { number: 3 }))).toBeVisible();
  expect(await served()).toEqual(["How was it?"]);
});

test("responses keep the version they answered, and the results follow the question", async ({ page }) => {
  await page.goto(`/submissions/${first}`);
  await expect(page.getByText("1. How was it?")).toBeVisible();
  await expect(page.getByText("Will you come back?")).toHaveCount(0);
  const summary = await ok(await admin.post("/results/summary", { data: { form_id: form.id } }));
  expect(summary.questions).toHaveLength(1);
  expect(summary.questions[0]).toMatchObject({ question: "How was it?", answered: 2 });
});

test("turning it off and on again publishes what's on the page, saved or not", async ({ page }) => {
  await page.goto(`/form/${form.id}`);
  await page.getByRole("button", { name: b.deactivate, exact: true }).click();
  await expect(page.getByRole("button", { name: b.activate, exact: true })).toBeVisible();
  await page.locator(`input[aria-label="${b.question}"]`).first().fill("Changed while off");
  await page.getByRole("button", { name: b.activate, exact: true }).click();
  await expect(page.getByText(fill(b.publish.live, { number: 4 }))).toBeVisible();
  expect(await served()).toEqual(["Changed while off"]);
  // the type of a published form can't change
  await expect(page.getByText(b.typeLocked)).toBeVisible();
  await expect(page.getByRole("button", { name: b.formTypeOption.exam, exact: true })).toBeDisabled();
});
