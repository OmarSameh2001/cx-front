import fs from "node:fs";

import { expect, request, test, type APIRequestContext } from "@playwright/test";

import {
  createIsolationFixture,
  removeIsolationFixture,
  signedIn,
  type IsoFixture,
} from "./isolation-fixture";

// T0.6.1 — organisation isolation, against the real API and database.
// Org A's admin creates one of everything; org B's admin (every permission in
// B) then tries every mounted route on A's data. Each attempt must be refused
// with 403 or 404, B's lists must not contain A's rows, and afterwards A's
// data must be unchanged. The attack tests only record what happened, so one
// run covers every route; the last test fails if anything was let through.
// The full list is written to test-results/isolation-report.json.

test.describe.configure({ mode: "serial" });
test.setTimeout(5 * 60_000);

const REFUSED = [403, 404];
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

let fx: IsoFixture;
let A: APIRequestContext;
let B: APIRequestContext;
// A's resources, by kind
const a: Record<string, number | string> = {};
type Result = { check: string; status: number; ok: boolean; note?: string };
const results: Result[] = [];
let auditIds: number[] = [];
// the Mentions modules' routes, unmounted (E0.3); every call must be 404
const PARKED = ["tenants", "keywords", "mentions", "platform-configs", "notification-rules", "notification-deliveries"];

function record(check: string, status: number, ok: boolean, note?: string) {
  results.push({ check, status, ok, note });
}

async function json(res: { json(): Promise<unknown>; text(): Promise<string> }) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** Create something as A and return its id; fails the setup if A can't. */
async function asA(method: "post" | "put", path: string, data: object, key: string, idField = "id") {
  const res = await A[method](path, { data });
  const body = (await json(res)) as Record<string, unknown> | null;
  if (![200, 201].includes(res.status()) || !body) {
    throw new Error(`setup: A ${method.toUpperCase()} ${path} → ${res.status()} ${JSON.stringify(body)}`);
  }
  a[key] = body[idField] as number | string;
  return body;
}

// a 1x1 PNG, for a real form picture (E2.1)
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

/** Uploads a form picture as `api` the way the browser does: start, send the
 * bytes to the storage provider, complete. Returns the file id. */
async function uploadPicture(api: APIRequestContext): Promise<number> {
  const start = await api.post("/files/uploads", {
    data: { purpose: "form_media", name: "iso.png", content_type: "image/png", size: PNG.length },
  });
  if (start.status() !== 201) throw new Error(`setup: picture upload start → ${start.status()} ${await start.text()}`);
  const { file, upload } = await start.json();
  // the storage provider gets no app cookies
  const storage = await request.newContext();
  const sent =
    upload.method === "PUT"
      ? await storage.put(upload.url, { headers: upload.headers, data: PNG })
      : await storage.post(upload.url, {
          multipart: { ...upload.fields, file: { name: "iso.png", mimeType: "image/png", buffer: PNG } },
        });
  await storage.dispose();
  if (!sent.ok()) throw new Error(`setup: picture upload to storage → ${sent.status()} ${(await sent.text()).slice(0, 200)}`);
  const done = await api.post(`/files/${file.id}/complete`);
  if (done.status() !== 200) throw new Error(`setup: picture upload complete → ${done.status()} ${await done.text()}`);
  return file.id;
}

/** B tries one request on A's data: anything but 403/404 is a finding. */
async function attack(method: string, path: string, data?: object) {
  const res = await B.fetch(path, { method, data });
  const status = res.status();
  const note = REFUSED.includes(status) ? undefined : (await res.text()).slice(0, 160);
  record(`${method} ${path}`, status, REFUSED.includes(status), note);
}

/** B lists something: refused, or a 200 that contains none of A's ids. */
async function listing(path: string, aIds: (number | string)[]) {
  const res = await B.get(path);
  const status = res.status();
  if (REFUSED.includes(status)) return record(`GET ${path} (list)`, status, true);
  const body = (await json(res)) as { items?: { id: unknown }[] } | { id: unknown }[] | null;
  const items = Array.isArray(body) ? body : body?.items ?? [];
  const ids = items.map((i) => i.id);
  const leaked = aIds.filter((id) => ids.includes(id));
  record(
    `GET ${path} (list)`,
    status,
    status === 200 && leaked.length === 0,
    leaked.length ? `contains A's ${leaked.join(", ")}` : status === 200 ? undefined : (await res.text()).slice(0, 160),
  );
}

test.beforeAll(async () => {
  // ~20 setup calls against a remote database: give the hook the same 5 min
  // as the tests (the file-level setTimeout doesn't cover hooks)
  test.setTimeout(5 * 60_000);
  fx = createIsolationFixture();
  A = await signedIn(fx.A.email);
  B = await signedIn(fx.B.email);

  // ── A's data: one of everything ──────────────────────────────────────────
  const roles = (await (await A.get("/roles")).json()).items as { id: number; name: string }[];
  a.role_manager = roles.find((r) => r.name === "manager")!.id;
  await asA("post", "/roles", { name: "E2E iso role" }, "role");
  await asA("post", "/units", { name: "A child", organisation_id: fx.A.org_id, parent_unit_id: fx.A.unit_id }, "unit");
  await asA("post", "/employees", {
    first_name: "Ann", last_name: "A", username: `e2e_iso_a_emp_${Date.now()}`,
    email: `iso-a-emp-${Date.now()}@example.com`, password: "secret123",
    unit_id: fx.A.unit_id, role_id: a.role_manager,
  }, "employee");

  const form = await asA("post", "/forms", {
    name: "E2E iso form", type: "questionnaire", submitter_type: ["employee", "customer"],
    fields: [{ question: "Q", type: "single_choice", options: ["Yes", "No"], is_required: true, order: 0 }],
  }, "form");
  await A.post(`/forms/${form.id}/activate`);
  a.form_token = (await (await A.get(`/forms/${form.id}`)).json()).public_token;
  a.field = (form.fields as { id: number }[])[0].id;

  // a submitted customer response, and A's own open employee draft
  const pub = await A.post(`/public/forms/${a.form_token}/submit`, {
    data: { customer: { email: "iso-customer@example.com", first_name: "Cus", last_name: "Tomer" }, answers: { [a.field]: "Yes" } },
  });
  if (pub.status() !== 201) throw new Error(`setup: public submit → ${pub.status()} ${await pub.text()}`);
  a.submission_customer = (await pub.json()).submission_id;
  await asA("post", "/submissions/start", { form_id: form.id }, "submission_draft");
  a.customer = (await (await A.get(`/submissions/${a.submission_customer}`)).json()).customer_id;

  await asA("post", "/assignments", { user_id: a.employee, unit_id: a.unit, description: "E2E iso" }, "assignment");

  // a form with A's own picture, as its cover and in a picture block (E2.1)
  a.picture = await uploadPicture(A);
  await asA("post", "/forms", {
    name: "E2E iso pictures", type: "questionnaire", submitter_type: ["customer"],
    settings: { theme: { cover: { file_id: a.picture } } },
    fields: [
      { question: "", type: "image", config: { image: { file_id: a.picture } }, order: 0 },
      { question: "Rate us", type: "nps", order: 1 },
    ],
  }, "picture_form");

  // A's audit entries (all the above were recorded) and an in-app notification
  const log = await A.get("/audit/events?limit=200");
  if (log.status() !== 200) throw new Error(`setup: A's audit log → ${log.status()} ${await log.text()}`);
  auditIds = ((await log.json()).items as { id: number }[]).map((e) => e.id);
  if (auditIds.length === 0) throw new Error("setup: A's actions recorded no audit entries");
  const test_ = await A.post("/notifications/test", { data: { channels: ["in_app"] } });
  if (test_.status() !== 200) throw new Error(`setup: A's test notification → ${test_.status()} ${await test_.text()}`);
  a.notification = ((await (await A.get("/notifications?limit=1")).json()).items[0]).id;
});

test.afterAll(async () => {
  fs.mkdirSync("test-results", { recursive: true });
  fs.writeFileSync("test-results/isolation-report.json", JSON.stringify({ fixture: fx, a, results }, null, 2));
  await Promise.all([A?.dispose(), B?.dispose()]);
  if (!process.env.E2E_KEEP_ISOLATION) removeIsolationFixture();
});

// ── lists ────────────────────────────────────────────────────────────────────

test("B's lists and lookups contain none of A's rows", async () => {
  await listing("/employees", [fx.A.employee_id, a.employee]);
  await listing("/forms", [a.form]);
  await listing("/forms/assigned-to-me", [a.form]);
  await listing("/submissions", [a.submission_customer, a.submission_draft]);
  await listing(`/submissions?form_id=${a.form}`, [a.submission_customer, a.submission_draft]);
  await listing("/submissions/mine", [a.submission_customer, a.submission_draft]);
  await listing("/assignments", [a.assignment]);
  await listing(`/assignments?user_id=${a.employee}`, [a.assignment]);
  await listing("/roles", [a.role, a.role_manager]);
  await listing("/organisations", [fx.A.org_id]);
  await listing(`/units?organisation_id=${fx.A.org_id}`, [fx.A.unit_id, a.unit]);
  await listing("/lookups/employees", [fx.A.employee_id, a.employee]);
  await listing("/lookups/customers", [a.customer]);
  await listing("/lookups/units", [fx.A.unit_id, a.unit]);
  await listing("/lookups/forms", [a.form]);
  await listing("/lookups/roles", [a.role, a.role_manager]);
  await listing("/audit/events?limit=200", auditIds);
  await listing("/notifications?limit=100", [a.notification]);
});

// ── reads and writes on A's rows ─────────────────────────────────────────────

test("B cannot read or change A's employees, units, roles and organisation", async () => {
  const e = `/employees/${a.employee}`;
  await attack("GET", e);
  await attack("PATCH", e, { first_name: "Hacked" });
  const u = `/units/${a.unit}`;
  await attack("GET", `${u}?organisation_id=${fx.A.org_id}`);
  await attack("GET", `${u}?organisation_id=${fx.B.org_id}`);
  await attack("PATCH", `${u}?organisation_id=${fx.A.org_id}`, { name: "Hacked" });
  const r = `/roles/${a.role}`;
  await attack("GET", r);
  await attack("PATCH", r, { name: "Hacked" });
  await attack("PUT", `${r}/permissions`, { permission_ids: [] });
  await attack("POST", `${r}/permissions`, { permission_ids: [1] });
  await attack("GET", `/organisations/${fx.A.org_id}`);
  await attack("PATCH", `/organisations/${fx.A.org_id}`, { name: "Hacked" });
});

test("B cannot read or change A's forms", async () => {
  const f = `/forms/${a.form}`;
  await attack("GET", f);
  await attack("PATCH", f, { name: "Hacked" });
  await attack("POST", `${f}/duplicate`);
  await attack("POST", `${f}/deactivate`);
  await attack("POST", `${f}/activate`);
  await attack("POST", `${f}/reveal-results`);
  await attack("POST", `${f}/public-token`);
});

test("B cannot read or change A's submissions", async () => {
  for (const id of [a.submission_customer, a.submission_draft]) {
    await attack("GET", `/submissions/${id}`);
    await attack("GET", `/submissions/${id}/detail`);
    await attack("GET", `/submissions/${id}/form`);
  }
  await attack("PATCH", `/submissions/${a.submission_draft}/draft`, { answers: {} });
  await attack("POST", `/submissions/${a.submission_customer}/reveal`);
  await attack("POST", "/results/query", { form_id: a.form });
});

test("B's results contain none of A's answers", async () => {
  // A's customer response has answer rows; B's organisation-wide query, by form, must not show them
  const res = await B.post("/results/query", { data: { group_by: ["form_id"], measures: ["count"] } });
  const body = (await json(res)) as { rows?: { form_id: number }[] } | null;
  const ok = res.status() === 200 && !(body?.rows ?? []).some((r) => r.form_id === a.form);
  record("POST /results/query (B's whole organisation)", res.status(), ok, ok ? undefined : JSON.stringify(body).slice(0, 160));
});

test("B cannot read or change A's assignments", async () => {
  await attack("GET", `/assignments/${a.assignment}`);
  await attack("PATCH", `/assignments/${a.assignment}`, { description: "Hacked" });
});

test("the parked Mentions routes are gone", async () => {
  for (const kind of PARKED) {
    await attack("GET", `/${kind}`);
    await attack("GET", `/${kind}/${ZERO_UUID}`);
    await attack("POST", `/${kind}`, { tenant_id: ZERO_UUID });
  }
});

test("B cannot read the history of A's records", async () => {
  await attack("GET", `/audit/records/role/${a.role}`);
  await attack("GET", `/audit/records/employee/${a.employee}`);
  await attack("GET", `/audit/records/unit/${a.unit}`);
  await attack("GET", `/audit/records/form/${a.form}`);
  await attack("GET", `/audit/records/organisation/${fx.A.org_id}`);
  // filtering B's own log by A's record finds nothing
  const res = await B.get(`/audit/events?entity_type=role&entity_id=${a.role}`);
  const body = (await json(res)) as { items?: unknown[] } | null;
  const ok = res.status() === 200 && (body?.items ?? []).length === 0;
  record("GET /audit/events?entity_type=role&entity_id=(A's role)", res.status(), ok, ok ? undefined : "lists A's entries");
});

test("B cannot touch A's notifications", async () => {
  // marking read answers 200 with nothing marked: only the caller's own are ever touched
  const read = await B.post(`/notifications/${a.notification}/read`);
  const marked = ((await json(read)) as { marked?: number } | null)?.marked;
  record(`POST /notifications/${a.notification}/read`, read.status(), read.status() === 200 && marked === 0,
    marked ? "marked A's notification" : undefined);
  await attack("POST", `/notifications/${a.notification}/unread`);
});

// ── creating things inside A ─────────────────────────────────────────────────

test("B cannot create things inside A or tie its own rows to A's", async () => {
  const stamp = Date.now();
  await attack("POST", "/units", { name: "B in A", organisation_id: fx.A.org_id });
  await attack("POST", "/employees", {
    first_name: "B", last_name: "InA", username: `e2e_iso_b_${stamp}`, email: `iso-b-${stamp}@example.com`,
    password: "secret123", unit_id: fx.B.unit_id, role_id: a.role_manager,
  });
  await attack("POST", "/employees", {
    first_name: "B", last_name: "Mgr", username: `e2e_iso_b2_${stamp}`, email: `iso-b2-${stamp}@example.com`,
    password: "secret123", unit_id: fx.B.unit_id, manager_id: a.employee,
  });
  await attack("PATCH", `/employees/${fx.B.employee_id}`, { manager_id: a.employee });
  await attack("POST", "/assignments", { user_id: a.employee, unit_id: a.unit });
  await attack("POST", "/assignments", { user_id: fx.B.employee_id, unit_id: a.unit });
  await attack("POST", "/forms", {
    name: "B form on A's units", type: "questionnaire", submitter_type: ["employee"],
    assigned_to_units: [a.unit], fields: [{ question: "Q", type: "text", order: 0 }],
  });
  await attack("POST", "/submissions/start", { form_id: a.form });
});

// ── deletes last, then A checks nothing changed ──────────────────────────────

test("B cannot delete A's rows", async () => {
  await attack("DELETE", `/submissions/${a.submission_draft}`);
  await attack("DELETE", `/roles/${a.role}/permissions/1`);
  await attack("DELETE", `/forms/${a.form}/public-token`);
  await attack("DELETE", `/assignments/${a.assignment}`);
  await attack("DELETE", `/forms/${a.form}`);
  await attack("DELETE", `/employees/${a.employee}`);
  await attack("DELETE", `/units/${a.unit}?organisation_id=${fx.A.org_id}`);
  await attack("DELETE", `/roles/${a.role}`);
  await attack("DELETE", `/organisations/${fx.A.org_id}`);
});

test("B cannot see, link or reuse A's form pictures, nor summarise A's results", async () => {
  await attack("GET", `/files/${a.picture}`);
  await attack("GET", `/files/${a.picture}/link`);
  await attack("PATCH", `/files/${a.picture}`, { name: "taken.png" });
  await attack("DELETE", `/files/${a.picture}`);
  await attack("POST", "/results/summary", { form_id: a.form });
  await attack("POST", "/results/summary", { form_id: a.picture_form });
  await attack("POST", `/forms/${a.picture_form}/duplicate`);
  // naming A's picture in B's own form is refused, and B's form isn't made
  for (const [label, body] of [
    ["picture block", { fields: [{ question: "", type: "image", config: { image: { file_id: a.picture } }, order: 0 }] }],
    ["cover", { settings: { theme: { cover: { file_id: a.picture } } }, fields: [{ question: "Q", type: "text", order: 0 }] }],
  ] as const) {
    const res = await B.post("/forms", {
      data: { name: "E2E iso stolen picture", type: "questionnaire", submitter_type: ["customer"], ...body },
    });
    const code = ((await json(res)) as { error?: string } | null)?.error;
    record(`POST /forms with A's picture as a ${label}`, res.status(),
      res.status() === 422 && code === "files.form_media_invalid",
      res.status() === 422 ? undefined : (await res.text()).slice(0, 160));
  }
});

test("A's data is unchanged afterwards", async () => {
  const checks: [string, string, (b: Record<string, unknown>) => boolean][] = [
    ["employee", `/employees/${a.employee}`, (b) => b.first_name === "Ann"],
    ["unit", `/units/${a.unit}?organisation_id=${fx.A.org_id}`, (b) => b.name === "A child"],
    ["role", `/roles/${a.role}`, (b) => b.name === "E2E iso role"],
    ["form", `/forms/${a.form}`, (b) => b.name === "E2E iso form" && b.is_active === true && b.public_token === a.form_token],
    ["draft submission", `/submissions/${a.submission_draft}`, (b) => b.status === "in_progress"],
    ["assignment", `/assignments/${a.assignment}`, (b) => b.description === "E2E iso"],
    ["unread notification", `/notifications?unread_only=true&limit=100`,
      (b) => ((b.items ?? []) as { id: unknown }[]).some((n) => n.id === a.notification)],
    ["organisation", `/organisations/${fx.A.org_id}`, (b) => b.name === "E2E Isolation Org A"],
    ["picture form, with its picture", `/forms/${a.picture_form}`,
      (b) => Object.keys((b.media ?? {}) as object).includes(String(a.picture))],
    ["picture", `/files/${a.picture}`, (b) => b.status === "ready" && b.attached_type === "form"],
  ];
  for (const [name, path, intact] of checks) {
    const res = await A.get(path);
    const body = ((await json(res)) ?? {}) as Record<string, unknown>;
    record(`A still has its ${name}`, res.status(), res.status() === 200 && intact(body),
      res.status() === 200 && !intact(body) ? "changed by B" : undefined);
  }
});

// ── verdict ──────────────────────────────────────────────────────────────────

test("no request from B reached A's data", () => {
  const findings = results.filter((r) => !r.ok).map((r) => `${r.status} ${r.check}${r.note ? ` — ${r.note}` : ""}`);
  expect(results.length, "checks ran").toBeGreaterThanOrEqual(97);
  expect(findings, `${findings.length} of ${results.length} checks failed`).toEqual([]);
});
