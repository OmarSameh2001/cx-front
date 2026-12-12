import { expect, test, type APIRequestContext } from "@playwright/test";

import enExam from "../messages/en/exam.json";
import enNav from "../messages/en/navigation.json";
import { ADMIN, AGENT, FormShelf, answerOn, card, ok, signedInAs, type MadeForm } from "./forms-e29";

// Exam leave prevention (app/exam/[formId]/page.tsx): while an attempt is in
// progress the menu, links and the back button keep the taker on the exam,
// closing the tab asks first, and coming back carries on with the same
// attempt and its saved answers. Once handed in, the taker may leave. The
// server side (resume, the clock, the other organisation) is
// e2e/gaps-exam-resume-curl.sh.

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.use({ actionTimeout: 15_000, storageState: AGENT });

const Q = { add: "Two and two?", city: "Capital of Egypt?" };

let admin: APIRequestContext;
let agent: APIRequestContext;
let shelf: FormShelf;
let form: MadeForm;

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  agent = await signedInAs(AGENT);
  shelf = new FormShelf(admin);
  form = await shelf.make({
    type: "exam",
    submitter_type: ["employee"],
    settings: { time_limit_minutes: 30, max_attempts: 2 },
    fields: [
      { question: Q.add, type: "single_choice", options: ["3", "4"], right_answer: "4", score_weight: 1, order: 0 },
      { question: Q.city, type: "single_choice", options: ["Cairo", "Alexandria"], right_answer: "Cairo", score_weight: 1, order: 1 },
    ],
  });
});

test.afterAll(async () => {
  await shelf?.clear();
  await admin?.dispose();
  await agent?.dispose();
});

test("an exam in progress keeps the taker until it is handed in", async ({ page, context }) => {
  await page.goto(`/exam/${form.id}`);
  await expect(page.getByText(enExam.attempt.replace("{number}", "1"))).toBeVisible();
  await answerOn(page, "en", "single_choice", form.f(Q.add), "4");
  const examUrl = page.url();

  // the menu doesn't take them away
  await page.getByRole("link", { name: enNav.mySubmissions }).first().click();
  await expect(page.getByText(enExam.leaveExam).first()).toBeVisible();
  expect(page.url()).toBe(examUrl);

  // nor does the back button
  await page.goBack();
  await expect(page.getByText(enExam.leaveExam).first()).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`/exam/${form.id}`);
  await expect(card(page, form.f(Q.add)).getByRole("radio", { name: "4", exact: true })).toBeChecked();

  // closing the tab asks first; staying keeps the exam open
  let asked = "";
  page.once("dialog", async (dialog) => {
    asked = dialog.type();
    await dialog.dismiss();
  });
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toBe("beforeunload");
  expect(page.isClosed()).toBe(false);

  // saved, then really left: a new tab carries on with the same attempt
  await page.getByRole("button", { name: enExam.saveDraft, exact: true }).click();
  await expect(page.getByText(enExam.draftSaved).first()).toBeVisible();
  // (the agent can't list responses: the admin looks)
  const started = await ok(await admin.get(`/submissions?form_id=${form.id}`));
  const attemptId = started.items[0].id;
  page.on("dialog", (dialog) => dialog.accept());
  await page.close({ runBeforeUnload: true });

  const again = await context.newPage();
  await again.goto(`/exam/${form.id}`);
  await expect(again.getByText(enExam.attempt.replace("{number}", "1"))).toBeVisible();
  await expect(card(again, form.f(Q.add)).getByRole("radio", { name: "4", exact: true })).toBeChecked();
  const listed = await ok(await admin.get(`/submissions?form_id=${form.id}`));
  expect(listed.items.map((s: { id: number }) => s.id)).toEqual([attemptId]);

  // handed in: leaving is allowed again
  await answerOn(again, "en", "single_choice", form.f(Q.city), "Cairo");
  await again.getByRole("button", { name: enExam.submit, exact: true }).first().click();
  const done = again.waitForResponse((r) => r.url().endsWith("/submit"));
  await again
    .getByRole("alertdialog", { name: enExam.confirmTitle })
    .getByRole("button", { name: enExam.submit, exact: true })
    .click();
  expect((await done).status()).toBe(200);
  await again.waitForURL(`**/submissions/${attemptId}`);
  await again.getByRole("link", { name: enNav.mySubmissions }).first().click();
  await again.waitForURL("**/submissions/mine");
  await expect(again.getByText(enExam.leaveExam)).toHaveCount(0);
});
