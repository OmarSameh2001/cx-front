import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import enOrganisation from "../messages/en/organisation.json";
import enSubmissions from "../messages/en/submissions.json";
import arForms from "../messages/ar/forms.json";
import enForms from "../messages/en/forms.json";
import { ADMIN, FormShelf, card, emailFor, fillDetails, ok, signedInAs, speak, submitPublic, type MadeForm } from "./forms-e29";

// E2.10 through the real screens. T2.10.10: an admin keeps an answer list on
// the Organisation page; a customer picks a country, one of its cities, a
// branch and an item of that list, in English and in Arabic, by mouse and by
// keyboard; the response is about the branch picked and shows names, not
// codes, and a list a form uses can't be deleted. T2.10.13: the form's reviewer puts the response in review, sees it
// overdue, rejects it with a reason, reopens and approves it, and the
// responses list filters by review. (The API side, refusals and another
// organisation are in e2e/e210-curl.sh and cx-api/tests/*_e210.py.)

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000 });

const L = enOrganisation.lookupLists;
const R = enSubmissions.review;
const P = enForms.lookup;
const run = Date.now();
const LIST_NAME = `E2E products ${run}`;
const BRANCH_NAME = `E2E picker branch ${run}`;
const Q = { country: "Your country", city: "Your city", branch: "Which branch?", product: "Which product?" };
const CUSTOMER = { first: "Pia", last: `Picker${run}` };

let admin: APIRequestContext;
let shelf: FormShelf;
let branchId = 0;
let listId = 0;
let form: MadeForm;
let submissionId = 0;

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
  const me = await ok(await admin.get("/auth/me"));
  const branch = await ok(
    await admin.post("/units", { data: { name: BRANCH_NAME, type: "branch", organisation_id: me.organisation_id } }),
    201
  );
  branchId = branch.id;
});

test.afterAll(async () => {
  await shelf?.clear();
  // the list stays: the (archived) form still uses it, so it can't be deleted;
  // the branch has a response about it, so it is switched off
  if (branchId) await admin?.patch(`/units/${branchId}`, { data: { is_active: false } });
  await admin?.dispose();
});

/** The form, made once the list exists. */
async function pickersForm(): Promise<MadeForm> {
  if (form) return form;
  form = await shelf.make({
    name: `E2E E2.10 pickers ${run}`,
    fields: [
      { question: Q.country, type: "lookup", order: 0, key: "country", config: { source: "country" } },
      { question: Q.city, type: "lookup", order: 1, config: { source: "city", country_key: "country" } },
      { question: Q.branch, type: "lookup", order: 2, config: { source: "branch", sets_subject: true } },
      { question: Q.product, type: "lookup", order: 3, config: { source: "list", list_id: listId } },
    ],
  });
  return form;
}

/** Types into a picker and picks the option with this name. */
async function pick(page: Page, fieldId: number, typed: string, option: string, change = P.change) {
  const box = card(page, fieldId);
  await box.getByRole("combobox").fill(typed);
  await box.getByRole("option", { name: option, exact: true }).click();
  await expectPicked(page, fieldId, option, change);
}

/** The answer is picked: the search is gone and its name shows (an open list shows the name too). */
async function expectPicked(page: Page, fieldId: number, option: string, change = P.change) {
  const box = card(page, fieldId);
  await expect(box.getByRole("combobox")).toHaveCount(0);
  await expect(box.getByRole("button", { name: change })).toBeVisible();
  await expect(box.getByText(option, { exact: true })).toBeVisible();
}

test.describe("an admin", () => {
  test.use({ storageState: ADMIN });

  test("keeps an answer list on the Organisation page", async ({ page }) => {
    await page.goto("/organisation");
    const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: L.title, exact: true }) });
    await panel.getByRole("button", { name: L.new, exact: true }).click();
    await panel.getByLabel(L.name, { exact: true }).fill(LIST_NAME);
    // its label wraps it, so its name grows with what it holds: found by its own tag
    const items = panel.locator("label", { hasText: L.items }).locator("textarea");

    // a line without a code is pointed out, and nothing is saved
    await items.fill("card | Credit card | بطاقة ائتمان\n| Personal loan");
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(L.badLine.replace("{line}", "2"))).toBeVisible();

    await items.fill("card | Credit card | بطاقة ائتمان\nloan | Personal loan | قرض شخصي");
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(L.saved)).toBeVisible();
    await expect(panel.getByRole("listitem").filter({ hasText: LIST_NAME })).toContainText("2 items");

    // opened again, it reads as it was written; a third item is added
    await panel.getByRole("button", { name: L.edit.replace("{name}", LIST_NAME), exact: true }).click();
    await expect(items).toHaveValue("card | Credit card | بطاقة ائتمان\nloan | Personal loan | قرض شخصي");
    await items.fill("card | Credit card | بطاقة ائتمان\nloan | Personal loan | قرض شخصي\nmortgage | Mortgage | تمويل عقاري");
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(panel.getByRole("listitem").filter({ hasText: LIST_NAME })).toContainText("3 items");

    const lists = await ok(await admin.get("/lookup-lists"));
    const saved = (Array.isArray(lists) ? lists : lists.items).find((l: { name: string }) => l.name === LIST_NAME);
    listId = saved.id;
    expect((await ok(await admin.get(`/lookup-lists/${listId}`))).items).toEqual([
      { code: "card", en: "Credit card", ar: "بطاقة ائتمان" },
      { code: "loan", en: "Personal loan", ar: "قرض شخصي" },
      { code: "mortgage", en: "Mortgage", ar: "تمويل عقاري" },
    ]);
  });
});

test.describe("a customer", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("picks a country, one of its cities, a branch and a list item", async ({ page }) => {
    const f = await pickersForm();
    // the page loads the form once, not again with every change (that put back
    // answers saved a moment before, losing the one just picked)
    let formLoads = 0;
    page.on("request", (r) => {
      if (r.method() === "GET" && new URL(r.url()).pathname.endsWith(`/public/forms/${f.token}`)) formLoads++;
    });
    await page.goto(`/public/form/${f.token}`);
    await fillDetails(page, "en", { email: emailFor("e210-pick"), ...CUSTOMER });

    // the city waits for its country
    await expect(card(page, f.f(Q.city)).getByText(P.countryFirst)).toBeVisible();
    await expect(card(page, f.f(Q.city)).getByRole("combobox")).toHaveCount(0);
    await pick(page, f.f(Q.country), "egy", "Egypt");

    // by keyboard: the first match is picked with Enter
    const city = card(page, f.f(Q.city)).getByRole("combobox");
    await city.fill("alex");
    await expect(card(page, f.f(Q.city)).getByRole("option")).toHaveText(["Alexandria"]);
    await city.press("Enter");
    await expectPicked(page, f.f(Q.city), "Alexandria");

    // only the organisation's own branches; a search that matches nothing says so
    await card(page, f.f(Q.branch)).getByRole("combobox").fill(`no such branch ${run}`);
    await expect(card(page, f.f(Q.branch)).getByText(P.none)).toBeVisible();
    await pick(page, f.f(Q.branch), BRANCH_NAME.slice(4), BRANCH_NAME);

    // the list offers all its items before anything is typed
    const product = card(page, f.f(Q.product));
    await product.getByRole("combobox").focus();
    await expect(product.getByRole("option")).toHaveText(["Credit card", "Personal loan", "Mortgage"]);
    await product.getByRole("option", { name: "Credit card", exact: true }).click();

    // an answer can be taken back and picked again
    await product.getByRole("button", { name: P.change }).click();
    await pick(page, f.f(Q.product), "loan", "Personal loan");

    expect(formLoads).toBe(1);
    const sent = await submitPublic(page, "en");
    submissionId = sent.submission_id;
    const detail = await ok(await admin.get(`/submissions/${submissionId}/detail`));
    expect(detail.answers).toEqual({
      [f.f(Q.country)]: "EG",
      [f.f(Q.city)]: "EG-alexandria",
      [f.f(Q.branch)]: String(branchId),
      [f.f(Q.product)]: "loan",
    });
    // the response is about the branch picked
    expect((await ok(await admin.get(`/submissions/${submissionId}`))).subject_unit_id).toBe(branchId);
  });

  test("meets the same pickers in Arabic", async ({ page }) => {
    const f = await pickersForm();
    await speak(page, "ar");
    await page.goto(`/public/form/${f.token}`);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await pick(page, f.f(Q.country), "مصر", "مصر", arForms.lookup.change);
    await pick(page, f.f(Q.city), "الإسك", "الإسكندرية", arForms.lookup.change);
    await pick(page, f.f(Q.branch), BRANCH_NAME.slice(4), BRANCH_NAME, arForms.lookup.change);
    const product = card(page, f.f(Q.product));
    await product.getByRole("combobox").focus();
    await expect(product.getByRole("option")).toHaveText(["بطاقة ائتمان", "قرض شخصي", "تمويل عقاري"]);

    // back after a reload, the answers show their names: a branch's code is
    // its id, and the page asks for its name by it
    await page.reload();
    await expectPicked(page, f.f(Q.branch), BRANCH_NAME, arForms.lookup.change);
    await expectPicked(page, f.f(Q.city), "الإسكندرية", arForms.lookup.change);

    // another country: the city picked for Egypt goes
    await card(page, f.f(Q.country)).getByRole("button", { name: arForms.lookup.change }).click();
    await pick(page, f.f(Q.country), "الأرد", "الأردن", arForms.lookup.change);
    await expect(card(page, f.f(Q.city)).getByRole("combobox")).toBeVisible();
    await expect(card(page, f.f(Q.city)).getByText("الإسكندرية", { exact: true })).toHaveCount(0);
  });
});

test.describe("the form's reviewer", () => {
  test.use({ storageState: ADMIN });

  test("reviews the response: overdue, rejected with a reason, reopened, approved", async ({ page }) => {
    expect(submissionId, "the customer's response").toBeTruthy();
    await page.goto(`/submissions/${submissionId}`);
    // the response shows names, not codes
    await expect(page.getByText("Alexandria", { exact: true })).toBeVisible();
    await expect(page.getByText("Personal loan", { exact: true })).toBeVisible();

    const panel = page.locator("section[aria-labelledby='review-title']");
    const chip = panel.locator("span.rounded-full").first();
    await expect(chip).toHaveText(R.status.none);
    await panel.getByRole("button", { name: R.start, exact: true }).click();
    await expect(chip).toHaveText(R.status.in_review);

    // a due date already gone: overdue
    await panel.getByLabel(R.due).fill("2020-01-01T09:00");
    await panel.getByRole("button", { name: R.saveDetails, exact: true }).click();
    await expect(panel.getByText(R.overdue, { exact: true })).toBeVisible();

    // rejecting needs a reason
    await panel.getByRole("button", { name: R.reject, exact: true }).click();
    await expect(page.getByText(R.reasonNeeded)).toBeVisible();
    await expect(chip).toHaveText(R.status.in_review);
    await panel.getByLabel(R.reasonForReject).fill("Wrong branch");
    await panel.getByRole("button", { name: R.reject, exact: true }).click();
    await expect(chip).toHaveText(R.status.rejected);
    await expect(panel.getByText("Wrong branch")).toBeVisible();
    // overdue is only for a response still in review
    await expect(panel.getByText(R.overdue, { exact: true })).toHaveCount(0);

    await panel.getByRole("button", { name: R.reopen, exact: true }).click();
    await expect(chip).toHaveText(R.status.in_review);
    await panel.getByRole("button", { name: R.approve, exact: true }).click();
    await expect(chip).toHaveText(R.status.approved);

    const stored = await ok(await admin.get(`/submissions/${submissionId}`));
    // a reason belongs to a rejection or a reopening: approving clears it
    expect(stored.review).toMatchObject({ status: "approved", reason: null });
    await expect(panel.getByText(R.reasonLabel)).toHaveCount(0);
    const history = await ok(await admin.get(`/audit/records/submission/${submissionId}`));
    expect(history.items.filter((i: { action: string }) => i.action === "submission.review_changed").length).toBeGreaterThanOrEqual(5);
  });

  test("filters the responses list by review", async ({ page }) => {
    const f = await pickersForm();
    await page.goto(`/form/${f.id}/submissions`);
    const row = page.getByText(CUSTOMER.last);
    await expect(row.first()).toBeVisible();
    await expect(page.getByRole("cell", { name: R.approved, exact: true })).toBeVisible();
    // its label wraps it, so its name includes the option chosen
    const filter = page.locator("label").filter({ has: page.getByText(enSubmissions.columns.review, { exact: true }) }).locator("select");
    await filter.selectOption({ label: R.rejected });
    await expect(row).toHaveCount(0);
    await filter.selectOption({ label: R.approved });
    await expect(row.first()).toBeVisible();
  });
});

test.describe("an admin, at the end", () => {
  test.use({ storageState: ADMIN });

  test("can't delete a list a form uses, and deletes one none uses", async ({ page }) => {
    await page.goto("/organisation");
    const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: L.title, exact: true }) });
    // the confirmation's button (an icon button elsewhere on the page has the same name)
    const confirm = page.locator("button").filter({ hasText: /^Delete$/ });

    // the form's picker would offer nothing, and its answers would lose their names
    await panel.getByRole("button", { name: L.delete.replace("{name}", LIST_NAME), exact: true }).click();
    await confirm.click();
    await expect(page.getByText(/Forms use this list/)).toBeVisible();
    await expect(page.getByText(form.name).last()).toBeVisible();
    expect((await admin.get(`/lookup-lists/${listId}`)).status()).toBe(200);
    const detail = await ok(await admin.get(`/submissions/${submissionId}/detail`));
    expect(detail.answers[form.f(Q.product)]).toBe("loan");

    // one no form uses goes
    const spare = await ok(
      await admin.post("/lookup-lists", { data: { name: `${LIST_NAME} spare`, items: [{ code: "a", en: "A" }] } }),
      201
    );
    await page.reload();
    await panel.getByRole("button", { name: L.delete.replace("{name}", `${LIST_NAME} spare`), exact: true }).click();
    await confirm.click();
    await expect(page.getByText(L.deleted)).toBeVisible();
    await expect(panel.getByText(`${LIST_NAME} spare`)).toHaveCount(0);
    expect((await admin.get(`/lookup-lists/${spare.id}`)).status()).toBe(404);
  });
});
