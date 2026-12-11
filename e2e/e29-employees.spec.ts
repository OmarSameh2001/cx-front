import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import {
  ADMIN, AGENT, FormShelf, WORDS, answerOn, card, made, ok, refused, signedInAs, speak, type MadeForm,
} from "./forms-e29";

// E2.9: employees answering forms and exams, through their screens and the
// API. What they are offered, drafts and two tabs, timed exams that send
// themselves, attempts, who a response is about, changing and revealing
// results, and what an employee must never reach.

test.setTimeout(120_000);
test.use({ actionTimeout: 15_000, storageState: AGENT });

let admin: APIRequestContext;
let agent: APIRequestContext;
let shelf: FormShelf;
let boss: { id: number; organisation_id: number; unit_id: number };
let me: { id: number; unit_id: number };
const branches: number[] = [];

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  agent = await signedInAs(AGENT);
  shelf = new FormShelf(admin);
  boss = (await ok(await admin.get("/auth/session"))).user;
  me = (await ok(await agent.get("/auth/session"))).user;
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  await shelf?.clear();
  for (const id of branches) {
    const gone = await admin.delete(`/units/${id}?organisation_id=${boss.organisation_id}`);
    if (gone.status() >= 300) await admin.patch(`/units/${id}?organisation_id=${boss.organisation_id}`, { data: { is_active: false } });
  }
  await admin?.dispose();
  await agent?.dispose();
});

const day = 24 * 3600 * 1000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const Q = "How was the shift?";
const field = (more: object = {}) => ({ question: Q, type: "single_choice", options: ["Good", "Bad"], is_required: true, order: 0, ...more });
const forStaff = (data: object) => shelf.make({ submitter_type: ["employee"], fields: [field()], ...data });
const start = (api: APIRequestContext, form: MadeForm, more: object = {}) => api.post("/submissions/start", { data: { form_id: form.id, ...more } });
const send = (api: APIRequestContext, id: number, answers: object) => api.post(`/submissions/${id}/submit`, { data: { answers } });
const finish = async (api: APIRequestContext, form: MadeForm, answers: object) => {
  const s = await ok(await start(api, form), 201);
  return ok(await send(api, s.id, answers));
};
const submitOnPage = async (page: Page, words: "en" | "ar" = "en") => {
  await page.getByRole("button", { name: WORDS[words].submit, exact: true }).click();
  const done = page.waitForResponse((r) => r.url().endsWith("/submit") && r.request().method() === "POST");
  await page.getByRole("alertdialog").getByRole("button", { name: WORDS[words].submit, exact: true }).click();
  const res = await done;
  expect(res.status(), await res.text()).toBe(200);
  return res.json();
};
/** A form's card on "My forms". */
const formCard = (page: Page, name: string) =>
  page.locator("div.rounded-lg").filter({ has: page.getByRole("heading", { name, exact: true }) }).last();

test.describe("my forms", () => {
  test("lists what can be answered, when, and how often", async ({ page }) => {
    const stamp = Date.now();
    const branch = await ok(
      await admin.post("/units", { data: { name: `E2E far branch ${stamp}`, organisation_id: boss.organisation_id, type: "branch", parent_unit_id: boss.unit_id } }), 201
    );
    branches.push(branch.id);
    const openOne = await forStaff({ name: `E2E open ${stamp}` });
    const soon = await forStaff({ name: `E2E soon ${stamp}`, settings: { opens_at: iso(day) } });
    const over = await forStaff({ name: `E2E over ${stamp}`, settings: { closes_at: iso(-day) } });
    const again = await forStaff({ name: `E2E again ${stamp}` });
    const once = await forStaff({ name: `E2E once ${stamp}`, settings: { one_response_per_person: true } });
    const elsewhere = await forStaff({ name: `E2E elsewhere ${stamp}`, assigned_to_units: [branch.id] });
    const customers = await shelf.make({ name: `E2E customers ${stamp}`, fields: [field()] });
    const off = await forStaff({ name: `E2E off ${stamp}` });
    await ok(await admin.post(`/forms/${off.id}/deactivate`));
    await finish(agent, again, { [again.f(Q)]: "Good" });
    await finish(agent, once, { [once.f(Q)]: "Good" });

    await page.goto("/dashboard");
    await expect(formCard(page, openOne.name).getByRole("link", { name: "Start" })).toHaveAttribute("href", `/exam/${openOne.id}`);
    await expect(formCard(page, soon.name)).toContainText("Opens");
    await expect(formCard(page, soon.name)).toContainText("Can't be answered now");
    await expect(formCard(page, soon.name).getByRole("link")).toHaveCount(0);
    await expect(formCard(page, over.name)).toContainText("Closed");
    for (const hidden of [elsewhere, customers, off]) await expect(page.getByText(hidden.name)).toHaveCount(0);

    await page.getByRole("button", { name: "Completed" }).click();
    await expect(formCard(page, again.name).getByRole("link", { name: "Answer again" })).toBeVisible();
    await expect(formCard(page, once.name).getByRole("link", { name: "View" })).toBeVisible();
    await expect(formCard(page, once.name).getByRole("link", { name: "Answer again" })).toHaveCount(0);

    // what isn't offered is refused
    await refused(await start(agent, elsewhere), 403, "submissions.not_your_unit");
    await refused(await start(agent, customers), 403, "submissions.submitter_not_allowed");
    await refused(await start(agent, off), 409);
    await refused(await start(agent, soon), 409, "submissions.not_open_yet");
    await refused(await start(agent, over), 409, "submissions.closed_on");
    await refused(await start(agent, once), 409, "submissions.already_responded");

    // the responses are listed by the form's name
    await page.goto(`/submissions/mine?form_id=${again.id}`);
    await expect(page.getByRole("cell", { name: again.name })).toBeVisible();
  });
});

test.describe("drafts", () => {
  test("two tabs at once share one attempt, and it is handed in once", async () => {
    const form = await forStaff({});
    const started = await Promise.all(Array.from({ length: 5 }, () => start(agent, form)));
    const ids = new Set<number>();
    for (const r of started) ids.add((await ok(r, 201)).id);
    expect(ids.size).toBe(1);
    const id = [...ids][0];
    const sent = await Promise.all(Array.from({ length: 3 }, () => send(agent, id, { [form.f(Q)]: "Good" })));
    expect(sent.map((r) => r.status()).sort()).toEqual([200, 409, 409]);
    const rows = await ok(await admin.post("/results/query", { data: { form_id: form.id, group_by: ["value"], measures: ["count"] } }));
    expect(rows.rows).toEqual([{ value: "Good", count: 1 }]);
  });

  test("an anonymous form's two tabs share one attempt too", async () => {
    const form = await forStaff({ settings: { anonymous: true } });
    const started = await Promise.all(Array.from({ length: 4 }, () => start(agent, form)));
    const ids = await Promise.all(started.map(async (r) => (await ok(r, 201)).id));
    expect(new Set(ids).size).toBe(1);
  });

  test("an autosave that crosses the submit never undoes it", async () => {
    const form = await forStaff({
      fields: [field(), { question: "Why?", type: "text", order: 1, visible_if: null }],
    });
    const saved = made(form.body);
    const s = await ok(await start(agent, form), 201);
    const why = String(saved.f("Why?"));
    const answers = { [String(form.f(Q))]: "Bad", [why]: "final" };
    await Promise.all([
      send(agent, s.id, answers),
      ...Array.from({ length: 4 }, () => agent.patch(`/submissions/${s.id}/draft`, { data: { answers: { [why]: "autosaved" } } })),
    ]);
    const detail = await ok(await admin.get(`/submissions/${s.id}/detail`));
    expect(detail.status).toBe("submitted");
    expect(detail.answers).toEqual(answers);
  });

  test("a prefilled link's answers are there to start from", async ({ page }) => {
    const form = await forStaff({ settings: { hidden_fields: [{ key: "shift" }] } });
    const link = await ok(
      await admin.post(`/forms/${form.id}/prefill-links`, { data: { hidden: { shift: "night" }, answers: { [form.f(Q)]: "Bad" } } }), 201
    );
    await page.goto(`/exam/${form.id}?prefill=${encodeURIComponent(link.token)}`);
    await expect(card(page, form.f(Q)).getByRole("radio", { name: "Bad" })).toBeChecked();
    const sent = await submitOnPage(page);
    const detail = await ok(await admin.get(`/submissions/${sent.id}/detail`));
    expect(detail).toMatchObject({ hidden_fields: { shift: "night" }, answers: { [form.f(Q)]: "Bad" } });
  });
});

test.describe("sections and logic", () => {
  test("an employee follows the same routes as a customer, in Arabic", async ({ page }) => {
    const NPS = "c".repeat(31) + "1";
    const form = await forStaff({
      sections: [
        { id: 1, title: "البداية", order: 0, routes: [{ when: { "<=": [{ var: `q.${NPS}` }, 6] }, to: 3 }] },
        { id: 2, title: "شكرًا", order: 1, next_section_id: "end" },
        { id: 3, title: "ما المشكلة", order: 2 },
      ],
      fields: [
        { key: NPS, question: "هل توصي؟", type: "nps", is_required: true, section_id: 1, order: 0 },
        { question: "ما أعجبك؟", type: "text", section_id: 2, order: 0 },
        { question: "ما أزعجك؟", type: "text", is_required: true, section_id: 3, order: 0 },
      ],
      settings: { endings: [{ id: 1, title: "سنصلح الأمر", section_id: 3 }] },
    });
    await speak(page, "ar");
    await page.goto(`/exam/${form.id}`);
    await expect(page.getByRole("heading", { name: "البداية" })).toBeVisible();
    await page.getByRole("button", { name: WORDS.ar.next, exact: true }).click();
    await expect(card(page, form.f("هل توصي؟")).getByRole("alert")).toHaveText(WORDS.ar.required);
    await answerOn(page, "ar", "nps", form.f("هل توصي؟"), 3);
    await page.getByRole("button", { name: WORDS.ar.next, exact: true }).click();
    await expect(page.getByRole("heading", { name: "ما المشكلة" })).toBeVisible();
    await answerOn(page, "ar", "text", form.f("ما أزعجك؟"), "الانتظار");
    const sent = await submitOnPage(page, "ar");
    await expect(page.getByRole("heading", { name: "سنصلح الأمر" })).toBeVisible();
    const detail = await ok(await admin.get(`/submissions/${sent.id}/detail`));
    expect(detail.answers).toEqual({ [form.f("هل توصي؟")]: 3, [form.f("ما أزعجك؟")]: "الانتظار" });
    expect(detail.fields.map((f: { question: string }) => f.question)).toEqual(["هل توصي؟", "ما أعجبك؟", "ما أزعجك؟"]);
    expect(detail.fields[1].skipped).toBe(true);
  });
});

test.describe("exams", () => {
  const examFields = [
    { question: "Two and two?", type: "single_choice", options: ["3", "4"], right_answer: "4", score_weight: 1, order: 0 },
    { question: "Pick both", type: "multi_choice", options: ["Yes, always", "No", "Maybe, sometimes"], right_answer: "Yes, always,Maybe, sometimes", score_weight: 1, order: 1 },
    { question: "Your email", type: "email", order: 2 },
  ];
  const exam = (settings: object, more: object = {}) =>
    shelf.make({ type: "exam", submitter_type: ["employee"], settings: { time_limit_minutes: 5, ...settings }, fields: examFields, ...more });

  test("never hand out the answer key, and mark choices that hold commas", async () => {
    const form = await exam({ max_attempts: 1 });
    expect(form.body.fields[1].right_answer).toBe("Yes, always,Maybe, sometimes");
    const s = await ok(await start(agent, form), 201);
    const served = JSON.stringify(await ok(await agent.get(`/submissions/${s.id}/form`)));
    for (const secret of ["right_answer", "score_weight", "scoring"]) expect(served).not.toContain(secret);
    await ok(await send(agent, s.id, { [form.f("Two and two?")]: "4", [form.f("Pick both")]: ["Maybe, sometimes", "Yes, always"] }));
    // not revealed: no score, no answers, no key
    const own = await ok(await agent.get(`/submissions/${s.id}/detail`));
    expect(own).toMatchObject({ score: null, answers: null, scores: null });
    expect(JSON.stringify(own.fields)).not.toContain("always");
    expect((await ok(await admin.get(`/submissions/${s.id}/detail`))).score).toBe(100);
    await refused(await start(agent, form), 409, "submissions.attempts_used");
  });

  test("send themselves when time runs out, without a half-typed answer, and try again if that fails", async ({ page }) => {
    const form = await exam({ max_attempts: 1 });
    await page.clock.install();
    await page.goto(`/exam/${form.id}`);
    await answerOn(page, "en", "single_choice", form.f("Two and two?"), "4");
    await answerOn(page, "en", "email", form.f("Your email"), "half@");
    let tries = 0;
    await page.route("**/submissions/*/submit", async (route) => {
      tries += 1;
      if (tries === 1) return route.abort();
      return route.continue();
    });
    await page.clock.fastForward("05:01");
    await expect(page.getByText("Time is up. Submitting your answers...").first()).toBeVisible();
    await expect(page.getByText("Your latest answers aren't saved yet. Retrying...")).toBeVisible();
    await page.clock.fastForward("00:06");
    await page.clock.runFor(2000);
    await page.waitForURL(/\/submissions\/\d+$/);
    expect(tries).toBe(2);
    const list = await ok(await admin.get(`/submissions?form_id=${form.id}`));
    expect(list.items[0]).toMatchObject({ status: "submitted", score: 50 });
    const detail = await ok(await admin.get(`/submissions/${list.items[0].id}/detail`));
    expect(detail.answers).toEqual({ [form.f("Two and two?")]: "4" });
  });

  test("warn about blanks, take another attempt, and show results once revealed", async ({ page }) => {
    const form = await exam({ max_attempts: 2 });
    await page.goto(`/exam/${form.id}`);
    await answerOn(page, "en", "single_choice", form.f("Two and two?"), "3");
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page.getByText(/You have 2 unanswered questions/)).toBeVisible();
    const done = page.waitForResponse((r) => r.url().endsWith("/submit"));
    await page.getByRole("button", { name: "Submit anyway" }).click();
    const first = await (await done).json();
    await page.waitForURL(`**/submissions/${first.id}`);
    await expect(page.getByText(/not.*revealed|results/i).first()).toBeVisible();

    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Completed" }).click();
    await formCard(page, form.name).getByRole("link", { name: "Start another attempt" }).click();
    await expect(page.getByText("Attempt #2")).toBeVisible();
    await answerOn(page, "en", "single_choice", form.f("Two and two?"), "4");
    await answerOn(page, "en", "multi_choice", form.f("Pick both"), ["Yes, always", "Maybe, sometimes"]);
    await answerOn(page, "en", "email", form.f("Your email"), "me@example.com");
    const second = await submitOnPage(page);
    await ok(await admin.post(`/forms/${form.id}/reveal-results`));
    await page.goto(`/submissions/${second.id}`);
    await expect(page.getByText("100", { exact: true })).toBeVisible();
    await expect(page.getByText("Correct answer: 4")).toBeVisible();
    await expect(page.getByText("Correct answer: Yes, always, Maybe, sometimes")).toBeVisible();
    await expect(page.getByText("Correct", { exact: true })).toHaveCount(2);
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Completed" }).click();
    await expect(formCard(page, form.name).getByRole("link", { name: "Start another attempt" })).toHaveCount(0);
    await expect(formCard(page, form.name)).toContainText("2/2");
  });

  test("need an answer that can be marked, and may have logic", async () => {
    const bad = await admin.post("/forms", {
      data: { name: "E2E bad exam", type: "exam", submitter_type: ["employee"], fields: [{ question: "Only a date", type: "date", order: 0 }] },
    });
    expect(bad.status()).toBe(422);
    // exams take rules since E2.10 (T2.10.23 exam branching)
    const key = "d".repeat(32);
    const withLogic = await shelf.make({
      type: "exam", submitter_type: ["employee"],
      fields: [
        { key, question: "A", type: "boolean", right_answer: "true", score_weight: 1, order: 0 },
        { question: "B", type: "text", order: 1, visible_if: { "==": [{ var: `q.${key}` }, true] } },
      ],
    });
    expect(withLogic.body.fields.some((f: { visible_if?: unknown }) => f.visible_if)).toBe(true);
  });
});

test.describe("who it's about, and after sending", () => {
  test("a required subject is asked for, offered from this organisation only, and counted there", async ({ page }) => {
    const branch = await ok(
      await admin.post("/units", { data: { name: `E2E visit branch ${Date.now()}`, organisation_id: boss.organisation_id, type: "branch", parent_unit_id: boss.unit_id } }), 201
    );
    branches.push(branch.id);
    const form = await forStaff({ settings: { subject: { employee: "off", unit: "required" } } });
    await page.goto(`/exam/${form.id}`);
    await answerOn(page, "en", "single_choice", form.f(Q), "Good");
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page.getByText("Choose who or which branch this response is about before submitting")).toBeVisible();
    await page.getByRole("button", { name: "Choose…" }).click();
    await page.getByPlaceholder("Search").fill("E2E visit branch");
    await page.getByRole("button", { name: branch.name }).click();
    await expect(page.getByRole("button", { name: branch.name })).toBeVisible();
    const sent = await submitOnPage(page);
    const detail = await ok(await admin.get(`/submissions/${sent.id}/detail`));
    expect(detail).toMatchObject({ subject_unit_id: branch.id, subject_source: "picked" });
    const at = await ok(await admin.post("/results/overview", { data: { form_id: form.id, filters: { branch_ids: [branch.id] } } }));
    expect(at.responses).toBe(1);
  });

  test("a sent response can be changed while the form allows it", async ({ page }) => {
    const form = await forStaff({ settings: { edit_window_minutes: 30 } });
    const sent = await finish(agent, form, { [form.f(Q)]: "Bad" });
    await page.goto(`/submissions/${sent.id}`);
    await page.getByRole("link", { name: "Change response" }).click();
    await expect(card(page, form.f(Q)).getByRole("radio", { name: "Bad" })).toBeChecked();
    await answerOn(page, "en", "single_choice", form.f(Q), "Good");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(`**/submissions/${sent.id}`);
    expect((await ok(await admin.get(`/submissions/${sent.id}/detail`))).answers).toEqual({ [form.f(Q)]: "Good" });
    await shelf.patch(form, { settings: { edit_window_minutes: null } });
    await refused(await agent.post(`/submissions/${sent.id}/edit`, { data: { answers: { [form.f(Q)]: "Bad" } } }), 409, "submissions.not_editable");
  });

  test("an anonymous form doesn't keep which employee answered", async () => {
    const form = await forStaff({ settings: { anonymous: true, one_response_per_person: true } });
    const sent = await finish(agent, form, { [form.f(Q)]: "Good" });
    await refused(await start(agent, form), 409, "submissions.already_responded");
    const detail = await ok(await admin.get(`/submissions/${sent.id}/detail`));
    expect(detail).toMatchObject({ anonymous: true, user_id: null, submitter_name: null });
    // they can still open their own
    await ok(await agent.get(`/submissions/${sent.id}`));
  });
});

test.describe("what an employee must never reach", () => {
  test("other people's responses, results, keys and settings", async () => {
    const form = await forStaff({ scoring: { enabled: true }, fields: [field({ right_answer: "Good", score_weight: 1 })] });
    const theirs = await finish(admin, form, { [form.f(Q)]: "Good" });
    for (const [method, path, data] of [
      ["GET", `/submissions/${theirs.id}`, undefined],
      ["GET", `/submissions/${theirs.id}/detail`, undefined],
      ["GET", `/submissions/${theirs.id}/form`, undefined],
      ["PATCH", `/submissions/${theirs.id}/draft`, { answers: {} }],
      ["POST", `/submissions/${theirs.id}/submit`, { answers: {} }],
      ["POST", `/submissions/${theirs.id}/edit`, { answers: {} }],
      ["POST", `/submissions/${theirs.id}/reveal`, undefined],
      ["PUT", `/submissions/${theirs.id}/grading`, { questions: {}, override: { score: 100, reason: "x" } }],
      ["DELETE", `/submissions/${theirs.id}`, undefined],
      ["POST", "/results/overview", { form_id: form.id }],
      ["POST", "/results/summary", { form_id: form.id }],
      ["POST", "/results/export", { form_id: form.id, format: "csv" }],
      ["GET", `/results/forms/${form.id}/filter-options`, undefined],
      ["PATCH", `/forms/${form.id}`, { name: "Hacked" }],
      ["POST", `/forms/${form.id}/publish`, undefined],
      ["POST", `/forms/${form.id}/regrade`, undefined],
      ["POST", `/forms/${form.id}/reveal-results`, undefined],
      ["POST", `/forms/${form.id}/prefill-links`, {}],
      ["POST", `/forms/${form.id}/public-token`, undefined],
      ["POST", `/forms/${form.id}/deactivate`, undefined],
      ["GET", `/forms/${form.id}/customer-assignments`, undefined],
      ["GET", "/audit/events", undefined],
    ] as [string, string, object | undefined][]) {
      const res = await agent.fetch(path, { method, data });
      expect([403, 404], `${method} ${path} → ${res.status()} ${(await res.text()).slice(0, 200)}`).toContain(res.status());
    }
    const list = await ok(await agent.get(`/submissions?form_id=${form.id}`));
    expect(list.items).toEqual([]);
    // the admin who answered can't mark themselves either
    await refused(await admin.put(`/submissions/${theirs.id}/grading`, { data: { questions: {}, override: { score: 100, reason: "me" } } }), 403, "submissions.grade_own");
  });
});
