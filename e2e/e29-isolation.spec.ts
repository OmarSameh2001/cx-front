import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { createIsolationFixture, removeIsolationFixture, signedIn, type IsoFixture } from "./isolation-fixture";
import { APP, emailFor, made, ok, speak, visitor, type MadeForm } from "./forms-e29";
import { PASSWORD } from "./users";

// E2.9: the form engine between two organisations. A has one of everything
// the form engine makes; B's admin, with every permission in B, tries every
// route on it, names A's rows inside B's own, and replays A's signed links.
// Another organisation's record must read as missing (404), never as
// forbidden, so B can't even learn that it exists. Reading what B may, its
// lists, results, exports and screens hold nothing of A's, and afterwards
// A's data is as it was. Inside A, a manager sees their own units' results.

test.describe.configure({ mode: "serial" });
test.setTimeout(5 * 60_000);
test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });

const TAG = "e29";
// a word only A's data holds: it must never reach B
const SECRET = `Zanzibar${Date.now()}`;

let fx: IsoFixture;
let A: APIRequestContext;
let B: APIRequestContext;
let anyone: APIRequestContext;
let form: MadeForm; // A's questionnaire, two versions, everything on
let exam: MadeForm; // A's exam
let mine: MadeForm; // B's own questionnaire
const a = {} as Record<
  "unit" | "branch" | "employee" | "customer" | "draft" | "response" | "graded" | "assignment" | "file" | "manager",
  number
>;
const links = {} as Record<"prefill" | "resume" | "edit" | "invite" | "attempt" | "started", string>;
let before: Record<string, unknown>;
const Q = `How was ${SECRET}?`;

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

async function snapshot(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [name, at] of [
    ["form", `/forms/${form.id}`],
    ["versions", `/forms/${form.id}/versions`],
    ["exam", `/forms/${exam.id}`],
    ["customer", `/customers/${a.customer}`],
    ["assignments", `/forms/${form.id}/customer-assignments`],
    ["response", `/submissions/${a.response}/detail`],
    ["graded", `/submissions/${a.graded}/detail`],
    ["draft", `/submissions/${a.draft}`],
    ["employee", `/employees/${a.employee}`],
    ["branch", `/units/${a.branch}?organisation_id=${fx.A.org_id}`],
    ["customers", "/customers?limit=200"],
    ["submissions", `/submissions?form_id=${form.id}`],
    ["limits", "/files/limits/submission_answer"],
  ] as const) {
    const res = await A.get(at);
    const body = res.status() === 200 ? await res.json() : res.status();
    // links to pictures are signed anew on every read
    // (and a version's count grows with the responses A itself takes below)
    out[name] = JSON.parse(
      JSON.stringify(body, (k, v) => (k === "media" ? Object.keys(v ?? {}) : k === "submission_count" ? undefined : v))
    );
  }
  return out;
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  fx = createIsolationFixture(TAG);
  A = await signedIn(fx.A.email);
  B = await signedIn(fx.B.email);
  anyone = await visitor();
  const stamp = Date.now();

  a.unit = fx.A.unit_id;
  a.branch = (await ok(await A.post("/units", { data: { name: `${SECRET} branch`, organisation_id: fx.A.org_id, type: "branch", parent_unit_id: fx.A.unit_id } }), 201)).id;
  // the token carries A's units: a new one has the new branch too
  expect((await A.post("/auth/refresh")).status()).toBe(200);
  const roles = (await ok(await A.get("/roles"))).items as { id: number; name: string }[];
  const manager = roles.find((r) => r.name === "manager")!.id;
  a.employee = (
    await ok(
      await A.post("/employees", {
        data: { first_name: SECRET, last_name: "Staff", username: `e29_iso_${stamp}`, email: `e29-iso-${stamp}@example.com`, password: PASSWORD, unit_id: a.branch, role_id: manager },
      }),
      201
    )
  ).id;
  a.manager = a.employee;

  // a picture for the form's cover
  const upload = await ok(await A.post("/files/uploads", { data: { purpose: "form_media", name: "cover.png", content_type: "image/png", size: PNG.length } }), 201);
  const storage = await visitor();
  const put = upload.upload.method === "PUT"
    ? await storage.put(upload.upload.url, { headers: upload.upload.headers, data: PNG })
    : await storage.post(upload.upload.url, { multipart: { ...upload.upload.fields, file: { name: "cover.png", mimeType: "image/png", buffer: PNG } } });
  expect(put.ok()).toBe(true);
  await storage.dispose();
  await ok(await A.post(`/files/${upload.file.id}/complete`));
  a.file = upload.file.id;

  const body = await ok(
    await A.post("/forms", {
      data: {
        name: `${SECRET} survey`, type: "questionnaire", submitter_type: ["customer", "employee"],
        settings: {
          allow_resume: true, edit_window_minutes: 60, shuffle_questions: true, hidden_fields: [{ key: "branch" }],
          subject: { employee: "optional", unit: "optional" }, theme: { cover: { file_id: a.file } },
        },
        scoring: { enabled: true, pass_mark: 50 },
        fields: [
          { question: Q, type: "single_choice", options: ["Good", "Bad"], right_answer: "Good", score_weight: 1, is_required: true, order: 0, tags: ["secret tag"] },
          { question: `Essay ${SECRET}`, type: "long_text", score_weight: 1, order: 1 },
        ],
      },
    }),
    201
  );
  form = made(body);
  await ok(
    await A.patch(`/forms/${form.id}`, { data: { fields: body.fields.map((f: { id: number }) => ({ ...f, help_text: SECRET })) } })
  );
  await ok(await A.post(`/forms/${form.id}/publish`));
  exam = made(
    await ok(
      await A.post("/forms", {
        data: {
          name: `${SECRET} exam`, type: "exam", submitter_type: ["employee"], settings: { max_attempts: 3 },
          fields: [{ question: `Exam ${SECRET}`, type: "boolean", right_answer: "true", score_weight: 1, order: 0 }],
        },
      }),
      201
    )
  );

  a.customer = (await ok(await A.post("/customers", { data: { email: emailFor("iso-a"), first_name: SECRET, last_name: "Customer", phone: "0100000" } }), 201)).id;
  const assigned = await ok(await A.post(`/forms/${form.id}/customer-assignments`, { data: { customer_ids: [a.customer] } }), 201);
  a.assignment = assigned.items[0].id;
  links.invite = assigned.items[0].invite_token;
  links.prefill = (
    await ok(await A.post(`/forms/${form.id}/prefill-links`, { data: { hidden: { branch: SECRET }, subject_employee_id: a.employee, subject_unit_id: a.branch } }), 201)
  ).token;
  const loaded = await ok(await anyone.get(`/public/forms/${form.token}`));
  links.attempt = loaded.attempt;
  links.started = loaded.started;
  const answers = { [form.f(Q)]: "Good", [form.f(`Essay ${SECRET}`)]: SECRET };
  const sent = await ok(
    await anyone.post(`/public/forms/${form.token}/submit`, {
      data: { customer: { email: emailFor("iso-a-guest"), first_name: SECRET, last_name: "Guest" }, answers, prefill: links.prefill },
    }),
    201
  );
  a.response = sent.submission_id;
  links.edit = sent.edit_token;
  links.resume = (await ok(await anyone.post(`/public/forms/${form.token}/drafts`, { data: { answers } }), 201)).resume_token;

  // an employee's draft, and a response graded by hand
  a.draft = (await ok(await A.post("/submissions/start", { data: { form_id: form.id } }), 201)).id;
  const staff = await signedIn(`e29-iso-${stamp}@example.com`);
  const own = await ok(await staff.post("/submissions/start", { data: { form_id: form.id } }), 201);
  await ok(await staff.post(`/submissions/${own.id}/submit`, { data: { answers } }));
  await staff.dispose();
  a.graded = own.id;
  await ok(
    await A.put(`/submissions/${a.graded}/grading`, { data: { questions: { [form.f(`Essay ${SECRET}`)]: { points: 0.5, comment: SECRET } }, override: null } })
  );

  mine = made(
    await ok(
      await B.post("/forms", {
        data: {
          name: "B survey", type: "questionnaire", submitter_type: ["customer", "employee"],
          settings: { allow_resume: true, edit_window_minutes: 60, subject: { employee: "optional", unit: "optional" }, hidden_fields: [{ key: "branch" }] },
          fields: [{ question: "Fine?", type: "single_choice", options: ["Good", "Bad"], order: 0 }],
        },
      }),
      201
    )
  );
  before = await snapshot();
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await Promise.all([A?.dispose(), B?.dispose(), anyone?.dispose()]);
  if (!process.env.E2E_KEEP_ISOLATION) removeIsolationFixture(TAG);
});

test("every route on A's records answers B as if they weren't there", async () => {
  const f = `/forms/${form.id}`;
  const calls: [method: string, path: string, data?: object][] = [
    ["GET", f], ["PATCH", f, { name: "Hacked" }], ["DELETE", f], ["POST", `${f}/duplicate`], ["POST", `${f}/activate`], ["POST", `${f}/deactivate`],
    ["POST", `${f}/publish`], ["POST", `${f}/reveal-results`], ["POST", `${f}/public-token`], ["DELETE", `${f}/public-token`],
    ["POST", `${f}/prefill-links`, { hidden: { branch: "x" } }], ["GET", `${f}/versions`], ["GET", `${f}/versions/1`], ["GET", `${f}/versions/2/diff`],
    ["GET", `${f}/versions/2/diff?against=1`], ["POST", `${f}/versions/1/restore`], ["POST", `${f}/regrade`],
    ["GET", `/forms/${exam.id}`], ["POST", `/forms/${exam.id}/regrade`],
    ["GET", `${f}/customer-assignments`], ["POST", `${f}/customer-assignments`, { customer_ids: [a.customer] }],
    ["POST", `${f}/customer-assignments/invitations`, {}], ["DELETE", `${f}/customer-assignments/${a.assignment}`],
    // A's assignment under B's own form
    ["DELETE", `/forms/${mine.id}/customer-assignments/${a.assignment}`],
    ["POST", `/forms/${mine.id}/customer-assignments/invitations`, { assignment_ids: [a.assignment] }],
    ["POST", "/results/query", { form_id: form.id }], ["POST", "/results/summary", { form_id: form.id }], ["POST", "/results/overview", { form_id: form.id }],
    ["POST", "/results/export", { form_id: form.id, format: "csv" }], ["POST", "/results/export", { form_id: form.id, format: "xlsx" }],
    ["GET", `/results/forms/${form.id}/filter-options`],
    ["POST", "/submissions/start", { form_id: form.id }], ["POST", "/submissions/start", { form_id: exam.id }],
    ["GET", `/customers/${a.customer}`], ["GET", `/customers/${a.customer}/responses`], ["GET", `/customers/${a.customer}/form-assignments`],
    ["PATCH", `/customers/${a.customer}`, { first_name: "Hacked" }], ["DELETE", `/customers/${a.customer}`],
    ["GET", `/employees/${a.employee}`], ["GET", `/employees/${a.employee}/reports`], ["GET", `/employees/${a.employee}/chain`],
    ["PATCH", `/employees/${a.employee}`, { first_name: "Hacked" }], ["DELETE", `/employees/${a.employee}`],
    ["GET", `/files/${a.file}`], ["GET", `/files/${a.file}/link`], ["PATCH", `/files/${a.file}`, { name: "x.png" }], ["DELETE", `/files/${a.file}`],
    ["POST", `/files/${a.file}/complete`],
    ["GET", `/files/limits/question?form_id=${form.id}&field_id=${form.f(Q)}`],
    ["GET", `/audit/records/form/${form.id}`], ["GET", `/audit/records/submission/${a.response}`], ["GET", `/audit/records/customer/${a.customer}`],
  ];
  for (const id of [a.response, a.graded, a.draft]) {
    const s = `/submissions/${id}`;
    calls.push(
      ["GET", s], ["GET", `${s}/detail`], ["GET", `${s}/form`], ["PATCH", `${s}/draft`, { answers: { [form.f(Q)]: "Bad" } }],
      ["POST", `${s}/submit`, { answers: { [form.f(Q)]: "Bad" } }], ["POST", `${s}/edit`, { answers: { [form.f(Q)]: "Bad" } }],
      ["POST", `${s}/reveal`], ["PUT", `${s}/grading`, { questions: {}, override: { score: 1, reason: "x" } }], ["DELETE", s],
      ["GET", `${s}/subject-options?kind=employee`], ["GET", `${s}/subject-options?kind=unit`]
    );
  }
  const leaks: string[] = [];
  for (const [method, at, data] of calls) {
    const res = await B.fetch(at, { method, data });
    const text = await res.text();
    if (res.status() !== 404 || text.includes(SECRET)) leaks.push(`${res.status()} ${method} ${at} ${text.slice(0, 160)}`);
  }
  expect(calls.length).toBeGreaterThan(80);
  expect(leaks, `${leaks.length} of ${calls.length}`).toEqual([]);
});

test("B's lists, lookups, results and log hold nothing of A's, however they are asked", async () => {
  const leaks: string[] = [];
  const look = async (method: string, at: string, data?: object) => {
    const res = await B.fetch(at, { method, data });
    const text = await res.text();
    if (text.includes(SECRET)) leaks.push(`${method} ${at} ${text.slice(Math.max(0, text.indexOf(SECRET) - 80), text.indexOf(SECRET) + 80)}`);
    if (res.status() >= 500) leaks.push(`${res.status()} ${method} ${at}`);
  };
  for (const at of [
    "/forms?limit=200", `/forms?name=${SECRET}`, `/forms?created_by=${fx.A.employee_id}`, "/forms/assigned-to-me?limit=200",
    "/submissions?limit=200", `/submissions?form_id=${form.id}`, `/submissions?submitter_search=${SECRET}`, `/submissions?unit_id=${a.unit}`,
    `/submissions?branch_id=${a.branch}`, `/submissions?subject_employee_id=${a.employee}`, "/submissions/mine?limit=200", `/submissions/mine?form_id=${form.id}`,
    "/customers?limit=200", `/customers?search=${SECRET}`, "/employees?limit=200", `/employees?search=${SECRET}`, `/employees?unit_id=${a.branch}`,
    `/units?organisation_id=${fx.A.org_id}`, `/units?organisation_id=${fx.B.org_id}`, "/files?limit=100",
    `/lookups/customers?search=${SECRET}`, `/lookups/employees?search=${SECRET}&scope=organisation`, `/lookups/units?search=${SECRET}`, `/lookups/forms?search=${SECRET}`,
    "/audit/events?limit=200", `/audit/events?entity_type=form&entity_id=${form.id}`, `/audit/events?entity_type=submission&entity_id=${a.response}`,
    "/notifications?limit=100",
  ]) await look("GET", at);
  for (const filters of [
    {}, { unit_ids: [a.unit, a.branch] }, { branch_ids: [a.branch] }, { subject_employee_ids: [a.employee] }, { unit_ids: [a.unit], include_sub_units: true },
    { question_keys: [form.key(Q)] },
  ]) {
    for (const group of [["form_id"], ["question_key"], ["value"], ["unit_id"], ["subject_employee_id"]]) {
      await look("POST", "/results/query", { group_by: group, measures: ["count"], filters });
    }
    for (const kind of ["summary", "overview"]) await look("POST", `/results/${kind}`, { form_id: mine.id, filters });
  }
  const counted = await ok(await B.post("/results/query", { data: { group_by: ["form_id"], measures: ["count"] } }));
  expect(counted.rows.filter((r: { form_id: number }) => [form.id, exam.id].includes(r.form_id))).toEqual([]);
  expect((await ok(await B.get(`/submissions?form_id=${form.id}`))).total).toBe(0);
  expect((await ok(await B.get(`/submissions?branch_id=${a.branch}`))).total).toBe(0);
  expect(leaks).toEqual([]);
});

test("B can't name A's people, places, customers or pictures inside its own forms", async () => {
  const fields = [{ question: "Q", type: "text", order: 0 }];
  const make = (more: object) => B.post("/forms", { data: { name: "B tie", type: "questionnaire", submitter_type: ["employee"], fields, ...more } });
  const outcome: [string, number, number[]][] = [];
  const note = async (what: string, res: { status(): number }, ...allowed: number[]) => {
    outcome.push([what, res.status(), allowed]);
  };
  await note("a form on A's unit", await make({ assigned_to_units: [a.branch] }), 404);
  await note("a form that notifies A's employee", await make({ settings: { notify: { employee_ids: [a.employee], channels: ["in_app"] } } }), 422);
  await note("a form with A's cover", await make({ settings: { theme: { cover: { file_id: a.file } } } }), 422);
  await note("a question with A's picture", await make({ fields: [{ question: "Q", type: "text", order: 0, config: { image: { file_id: a.file } } }] }), 422);
  await note("patching A's unit onto B's form", await B.patch(`/forms/${mine.id}`, { data: { assigned_to_units: [a.branch] } }), 404);
  await note("patching A's employee into B's notices", await B.patch(`/forms/${mine.id}`, { data: { settings: { notify: { employee_ids: [a.employee], channels: ["in_app"] } } } }), 422);
  await note("taking A's question into B's form", await B.patch(`/forms/${mine.id}`, { data: { fields: [{ id: form.f(Q), question: "Mine", type: "text", order: 0 }] } }), 422);
  await note("a link about A's employee", await B.post(`/forms/${mine.id}/prefill-links`, { data: { subject_employee_id: a.employee } }), 404);
  await note("a link about A's branch", await B.post(`/forms/${mine.id}/prefill-links`, { data: { subject_unit_id: a.branch } }), 404);
  await note("assigning A's customer", await B.post(`/forms/${mine.id}/customer-assignments`, { data: { customer_ids: [a.customer] } }), 404);
  await note("starting about A's employee", await B.post("/submissions/start", { data: { form_id: mine.id, subject_employee_id: a.employee } }), 404);
  await note("starting about A's branch", await B.post("/submissions/start", { data: { form_id: mine.id, subject_unit_id: a.branch } }), 404);
  const draft = await ok(await B.post("/submissions/start", { data: { form_id: mine.id } }), 201);
  await note("picking A's employee", await B.patch(`/submissions/${draft.id}/draft`, { data: { answers: {}, subject: { employee_id: a.employee, unit_id: null } } }), 404);
  await note("picking A's branch", await B.patch(`/submissions/${draft.id}/draft`, { data: { answers: {}, subject: { employee_id: null, unit_id: a.branch } } }), 404);
  for (const kind of ["employee", "unit"]) {
    const options = await ok(await B.get(`/submissions/${draft.id}/subject-options?kind=${kind}&limit=100`));
    expect(JSON.stringify(options)).not.toContain(SECRET);
  }
  await note("making A's employee a manager", await B.patch(`/employees/${fx.B.employee_id}`, { data: { manager_id: a.employee } }), 404);
  await note("making A's employee a head", await B.patch(`/units/${fx.B.unit_id}?organisation_id=${fx.B.org_id}`, { data: { head_employee_id: a.employee } }), 404, 422);
  await note("putting B's unit under A's", await B.patch(`/units/${fx.B.unit_id}?organisation_id=${fx.B.org_id}`, { data: { parent_unit_id: a.unit } }), 400);
  expect(outcome.filter(([, status, allowed]) => !allowed.includes(status))).toEqual([]);
  // a question id of A's never becomes B's, and answers to it are dropped
  const sent = await ok(await B.post(`/submissions/${draft.id}/submit`, { data: { answers: { [mine.f("Fine?")]: "Good", [form.f(Q)]: "Bad" } } }));
  expect((await ok(await B.get(`/submissions/${sent.id}/detail`))).answers).toEqual({ [mine.f("Fine?")]: "Good" });
});

test("A's signed links mean nothing on B's form, and B's nothing on A's", async () => {
  const at = `/public/forms/${mine.token}`;
  const customer = { email: emailFor("cross"), first_name: "C", last_name: "Ross" };
  const answers = { [mine.f("Fine?")]: "Good" };
  const codes: Record<string, number> = {};
  codes.prefill = (await anyone.get(`${at}?prefill=${encodeURIComponent(links.prefill)}`)).status();
  codes.prefillSubmit = (await anyone.post(`${at}/submit`, { data: { customer, answers, prefill: links.prefill } })).status();
  codes.invite = (await anyone.get(`${at}?invite=${encodeURIComponent(links.invite)}`)).status();
  codes.inviteSubmit = (await anyone.post(`${at}/submit`, { data: { answers, invite: links.invite } })).status();
  codes.resume = (await anyone.get(`${at}/drafts/${encodeURIComponent(links.resume)}`)).status();
  codes.resumePut = (await anyone.put(`${at}/drafts/${encodeURIComponent(links.resume)}`, { data: { answers } })).status();
  codes.resumeSubmit = (await anyone.post(`${at}/submit`, { data: { customer, answers, resume_token: links.resume } })).status();
  codes.edit = (await anyone.get(`${at}/responses/${encodeURIComponent(links.edit)}`)).status();
  codes.editPut = (await anyone.put(`${at}/responses/${encodeURIComponent(links.edit)}`, { data: { answers } })).status();
  expect(codes).toEqual({
    prefill: 422, prefillSubmit: 422, invite: 422, inviteSubmit: 422, resume: 404, resumePut: 404, resumeSubmit: 404, edit: 404, editPut: 404,
  });
  // an attempt or a start time of A's is ignored, not trusted
  const kept = await ok(await anyone.post(`${at}/submit`, { data: { customer, answers, attempt: links.attempt, started: links.started } }), 201);
  const detail = await ok(await B.get(`/submissions/${kept.submission_id}/detail`));
  expect(detail.duration_seconds).toBeNull();
  // B's own link, on A's form
  const own = await ok(await B.post(`/forms/${mine.id}/prefill-links`, { data: { hidden: { branch: "b" } } }), 201);
  expect((await anyone.get(`/public/forms/${form.token}?prefill=${encodeURIComponent(own.token)}`)).status()).toBe(422);
  // a question of A's has no limits on B's link, and takes no upload there
  // (it reads like an id that was never given out)
  const limits = async (id: number) => {
    const res = await anyone.get(`${at}/fields/${id}/limits`);
    return [res.status(), await res.text()];
  };
  expect(await limits(form.f(Q))).toEqual(await limits(2_000_000_000));
  expect([404, 422]).toContain(
    (await anyone.post(`${at}/uploads`, { data: { field_id: form.f(Q), name: "x.pdf", content_type: "application/pdf", size: 10 } })).status()
  );
});

test("the same person is a different customer in each organisation", async () => {
  const email = emailFor("both");
  const who = { email, first_name: "Bo", last_name: "Th" };
  await ok(await A.patch(`/forms/${form.id}`, { data: { settings: { one_response_per_person: true } } }));
  const inA = await ok(await anyone.post(`/public/forms/${form.token}/submit`, { data: { customer: who, answers: { [form.f(Q)]: "Good" } } }), 201);
  const inB = await ok(await anyone.post(`/public/forms/${mine.token}/submit`, { data: { customer: { ...who, first_name: "Other" }, answers: { [mine.f("Fine?")]: "Good" } } }), 201);
  const idA = (await ok(await A.get(`/submissions/${inA.submission_id}`))).customer_id;
  const idB = (await ok(await B.get(`/submissions/${inB.submission_id}`))).customer_id;
  expect(idA).not.toBe(idB);
  expect((await B.get(`/customers/${idA}`)).status()).toBe(404);
  expect((await A.get(`/customers/${idB}`)).status()).toBe(404);
  expect((await ok(await A.get(`/customers/${idA}`))).first_name).toBe("Bo");
  expect((await ok(await B.get(`/customers/${idB}`))).first_name).toBe("Other");
  await ok(await A.patch(`/forms/${form.id}`, { data: { settings: { one_response_per_person: false } } }));
});

test("an import by B never reaches A's customers, employees or units", async () => {
  const theirs = (await ok(await A.get(`/customers/${a.customer}`))).email;
  const staff = (await ok(await A.get(`/employees/${a.employee}`))).email;
  const python = process.env.E2E_API_PYTHON ?? path.resolve(__dirname, process.platform === "win32" ? "../../cx-api/venv/Scripts/python.exe" : "../../cx-api/venv/bin/python");
  const dir = mkdtempSync(path.join(os.tmpdir(), "e29-"));
  const send = async (kind: string, edit: Record<string, unknown>) => {
    const template = await B.get(`/${kind}/import/template`);
    expect(template.status()).toBe(200);
    const file = path.join(dir, `${kind}.xlsx`);
    const fs = await import("node:fs");
    fs.writeFileSync(file, await template.body());
    const script = [
      "import sys, json", "from openpyxl import load_workbook", "p, row = sys.argv[1], json.loads(sys.argv[2])",
      "b = load_workbook(p); s = b.worksheets[0]",
      "heads = [str(c.value or '').strip().lower().rstrip('*').strip() for c in s[1]]",
      "s.delete_rows(2, s.max_row)",
      "for i, h in enumerate(heads, 1):",
      "    v = next((v for k, v in row.items() if k == h), None)",
      "    if v is not None: s.cell(row=2, column=i, value=v)",
      "b.save(p); print(json.dumps(heads))",
    ].join("\n");
    const heads = execFileSync(python, ["-c", script, file, JSON.stringify(edit)], { encoding: "utf8" });
    const res = await B.post(`/${kind}/import`, {
      multipart: { file: { name: `${kind}.xlsx`, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: readFileSync(file) }, commit: "true" },
    });
    return { status: res.status(), body: await res.json(), heads };
  };
  const customers = await send("customers", { email: theirs, first_name: "Hijack", last_name: "Ed" });
  expect(customers.status, JSON.stringify(customers)).toBe(200);
  // B got a customer of its own, and A's record is untouched
  expect(customers.body, customers.heads).toMatchObject({ created: 1, updated: 0, committed: true });
  expect((await ok(await B.get(`/customers?search=Hijack`))).total).toBe(1);
  expect((await ok(await A.get(`/customers/${a.customer}`))).first_name).toBe(SECRET);
  const employees = await send("employees", { email: staff, first_name: "Hijack", last_name: "Ed", unit: "B HQ", role: "agent" });
  // an employee's email is one person across the platform: refused, nothing changed
  expect(employees.body, employees.heads).toMatchObject({ committed: false });
  expect(employees.body.errors.length).toBeGreaterThan(0);
  const after = await ok(await A.get(`/employees/${a.employee}`));
  expect(after).toMatchObject({ first_name: SECRET, email: staff, unit_id: a.branch });
  expect(JSON.stringify(employees.body)).not.toContain(SECRET);
  const units = await send("units", { external_id: "e29", name: `${SECRET} branch`, type: "branch", parent: `${SECRET} branch` });
  expect((await ok(await A.get(`/units/${a.branch}?organisation_id=${fx.A.org_id}`))).organisation_id).toBe(fx.A.org_id);
  // a unit of its own, under a parent it can't see
  expect(units.body, units.heads).toMatchObject({ committed: false });
});

test("inside A, a manager's results and exports are their own units'", async () => {
  const email = (await ok(await A.get(`/employees/${a.manager}`))).email;
  const manager = await signedIn(email);
  // a response that counts under A's head office, outside the manager's branch
  const hq = await ok(await A.post(`/forms/${form.id}/prefill-links`, { data: { subject_unit_id: a.unit } }), 201);
  await ok(
    await anyone.post(`/public/forms/${form.token}/submit`, {
      data: { customer: { email: emailFor("hq"), first_name: "Head", last_name: "Office" }, answers: { [form.f(Q)]: "Bad", [form.f(`Essay ${SECRET}`)]: "only for head office" }, prefill: hq.token },
    }),
    201
  );
  const all = await ok(await A.post("/results/overview", { data: { form_id: form.id } }));
  const part = await ok(await manager.post("/results/overview", { data: { form_id: form.id } }));
  expect(all.scope).toBe("organisation");
  expect(part.scope).toBe("units");
  expect(part.responses).toBeLessThan(all.responses);
  // asking for another unit, or for everything under it, adds nothing
  for (const filters of [{ unit_ids: [a.unit] }, { unit_ids: [a.unit], include_sub_units: true }, { branch_ids: [a.unit] }]) {
    const asked = await ok(await manager.post("/results/overview", { data: { form_id: form.id, filters } }));
    expect(asked.responses).toBeLessThanOrEqual(part.responses);
  }
  const csv = await (await manager.post("/results/export", { data: { form_id: form.id, format: "csv" } })).text();
  expect(csv).not.toContain("only for head office");
  const summary = JSON.stringify(await ok(await manager.post("/results/summary", { data: { form_id: form.id } })));
  expect(summary).not.toContain("only for head office");
  const options = JSON.stringify(await ok(await manager.get(`/results/forms/${form.id}/filter-options`)));
  expect(options).not.toContain("A HQ");
  await manager.dispose();
});

test("B's screens show nothing of A's, in either language", async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page: Page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Email address").fill(fx.B.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Login" }).click();
  await page.waitForURL((u) => u.pathname === "/");
  for (const lang of ["en", "ar"] as const) {
    await speak(page, lang);
    for (const at of [
      `/form/${form.id}`, `/form/${form.id}/results`, `/form/${form.id}/submissions`, `/submissions/${a.response}`, `/submissions/${a.graded}`,
      `/exam/${form.id}`, `/exam/${exam.id}`, `/customers/${a.customer}`, "/form", "/customers", "/employees", "/organisation", "/audit", "/submissions/mine", "/dashboard",
    ]) {
      await page.goto(`${APP}${at}`);
      await page.waitForLoadState("networkidle");
      expect(await page.locator("body").innerText(), at).not.toContain(SECRET);
      expect(await page.locator("input, textarea").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value).join(" ")), at).not.toContain(SECRET);
    }
  }
  await context.close();
});

test("afterwards A's data is as it was", async () => {
  const now = await snapshot();
  // what the tests above did as A themselves
  const added = (now.submissions as { total: number }).total - (before.submissions as { total: number }).total;
  expect(added).toBe(2);
  for (const part of ["versions", "exam", "customer", "assignments", "response", "graded", "draft", "employee", "branch", "limits"]) {
    expect(now[part], part).toEqual(before[part]);
  }
  expect(now.form).toEqual(before.form);
});
