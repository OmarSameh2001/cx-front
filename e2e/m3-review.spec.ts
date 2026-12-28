import { expect as baseExpect, test, type Page } from "@playwright/test";

import enSubmissions from "../messages/en/submissions.json";
import { signedInAs } from "./forms-e29";
import { API_URL, USERS } from "./users";

// The review panel of a response (B2, B3): that the sender reads the reason of
// a rejection, and that nobody reviews what they sent themselves. The API's
// answers are made up here, so nothing is saved.

const expect = baseExpect.configure({ timeout: 15_000 });
test.use({ storageState: USERS.orgAdmin.storage });

const R = enSubmissions.review;
const SUBMISSION = 987654325;

async function open(page: Page, more: object, status: string | null = "in_review") {
  const response = {
    id: SUBMISSION, form_id: 1, status: "submitted", started_at: "2026-12-01T08:00:00Z", expires_at: null,
    submitted_at: "2026-12-01T08:05:00Z", attempt_number: 1, results_revealed: true, score: null, customer_id: null,
    user_id: 987654326, submitter_name: "Salma Sender", form_name: "Leave form", anonymous: false, scored: false, decision: null,
    review: {
      status, assignee_id: null, assignee_name: null, due_at: null, overdue: false, reviewed_at: null, reviewed_by: null,
      reason: null, by_workflow: false,
    },
    ...more,
  };
  const field = { id: 1, order: 0, type: "text", is_required: false, score_weight: 0, question: "Why?" };
  const detail = { ...response, answers: { 1: "Because" }, fields: [field], sections: [], can_review: true, can_grade: false };
  const api = new URL(API_URL).origin;
  for (const [path, json] of [[`/submissions/${SUBMISSION}`, response], [`/submissions/${SUBMISSION}/detail`, detail]] as const) {
    await page.route((url) => url.origin === api && url.pathname === path, (route) => route.fulfill({ json }));
  }
  await page.goto(`/submissions/${SUBMISSION}`);
  const panel = page.getByRole("region", { name: R.title, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

test("whoever rejects is told that the sender reads the reason", async ({ page }) => {
  const panel = await open(page, {});
  await expect(panel.getByText(R.reasonReaders)).toBeVisible();
  await expect(panel.getByLabel(R.reasonForReject)).toHaveAccessibleDescription(R.reasonReaders);
});

for (const [why, more, status] of [
  ["an anonymous form", { anonymous: true, user_id: null, submitter_name: null }, "in_review"],
  ["a customer", { user_id: null, customer_id: 5 }, "in_review"],
  ["reopening", {}, "rejected"],
] as const) {
  test(`nothing is said of the sender for ${why}`, async ({ page }) => {
    const panel = await open(page, more, status);
    await expect(panel.getByRole("button", { name: R.saveDetails })).toBeVisible();
    await expect(panel.getByText(R.reasonReaders)).toHaveCount(0);
  });
}

test("one's own response is somebody else's to review", async ({ page }) => {
  const admin = await signedInAs(USERS.orgAdmin.storage);
  const me = await (await admin.get("/auth/me")).json();
  await admin.dispose();
  const panel = await open(page, { user_id: me.id });
  await expect(panel.getByText(R.ownResponse)).toBeVisible();
  await expect(panel.getByRole("button")).toHaveCount(0);
  await expect(panel.getByRole("textbox")).toHaveCount(0);
});
