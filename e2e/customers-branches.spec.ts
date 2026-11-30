import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, request, test, type APIRequestContext } from "@playwright/test";

import { API_URL, PASSWORD, USERS, uniqueName } from "./users";

// E2.5 in the browser: the customers screen and its import, a manager picked
// on the employee form, the employee or branch a response is about (from a
// signed link, or picked by a signed-in respondent), and a customer
// answering through their personal link. Needs cx-api on the seeded
// database with migration a2b3c4d5e6f7 applied.

test.describe.configure({ mode: "serial" });

const API_DIR = path.resolve(__dirname, "../../cx-api");
const PYTHON =
  process.env.E2E_API_PYTHON ??
  (process.platform === "win32" ? "venv\\Scripts\\python.exe" : "venv/bin/python");

// an .xlsx with these rows (the first is the header), made with openpyxl
function workbook(rows: string[][]): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "e2e-xlsx-")), "sheet.xlsx");
  const script =
    "import json, sys\nfrom openpyxl import Workbook\nwb = Workbook(); ws = wb.active; ws.title = 'data'\n" +
    "for r in json.loads(sys.argv[2]): ws.append(r)\nwb.save(sys.argv[1])";
  execFileSync(PYTHON, ["-I", "-c", script, file, JSON.stringify(rows)], { cwd: API_DIR });
  return file;
}

const run = Date.now();
const name = uniqueName();
let api: APIRequestContext; // Acme's org admin
let me: { id: number; unit_id: number };
let sara: number;
let boss: number;
let form: { id: number; public_token: string; question: number };
const employees: number[] = [];
const customers: number[] = [];

// the response's JSON, once its status is the one expected
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok(res: Awaited<ReturnType<APIRequestContext["get"]>>, status = 200): Promise<any> {
  expect(res.status(), await res.text()).toBe(status);
  return res.json();
}

async function employee(label: string): Promise<number> {
  const created = await ok(
    await api.post("/employees", {
      data: {
        first_name: "E2E",
        last_name: `${label} ${run}`,
        username: `e2e-${label}-${run}`,
        email: `e2e-${label}-${run}@acme.com`,
        password: PASSWORD,
        unit_id: me.unit_id,
      },
    }),
    201
  );
  employees.push(created.id);
  return created.id;
}

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: API_URL, storageState: USERS.orgAdmin.storage });
  me = (await ok(await api.get("/auth/session"))).user;
  boss = await employee("boss");
  sara = await employee("sara");
  const created = await ok(
    await api.post("/forms", {
      data: {
        name,
        type: "questionnaire",
        submitter_type: ["customer", "employee"],
        settings: { captcha: false, subject: { employee: "optional", unit: "off" } },
        fields: [{ question: "How was your visit?", type: "rating", is_required: true, order: 0 }],
      },
    }),
    201
  );
  form = { id: created.id, public_token: created.public_token, question: created.fields[0].id };
});

test.afterAll(async () => {
  if (form) {
    await api.post(`/forms/${form.id}/deactivate`);
    await api.delete(`/forms/${form.id}/public-token`);
    await api.patch(`/forms/${form.id}`, { data: { is_archived: true } });
  }
  for (const id of customers) await api.delete(`/customers/${id}`); // those with responses stay
  for (const id of employees.reverse()) await api.delete(`/employees/${id}`);
  await api.dispose();
});

test.describe("organisation admin", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("adds, finds and opens a customer", async ({ page }) => {
    await page.goto("/customers");
    await page.getByRole("button", { name: "Add customer" }).click();
    await page.getByLabel("First name *").fill("Mona");
    await page.getByLabel("Last name *").fill(`Test ${run}`);
    await page.getByLabel("Email *").fill(`e2e-mona-${run}@example.com`);
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByText("Customer added.")).toBeVisible();

    await page.getByLabel("Search by name, email, phone or ID").fill(`e2e-mona-${run}`);
    const row = page.getByRole("row", { name: new RegExp(`Mona Test ${run}`) });
    await expect(row).toBeVisible();
    const found = await ok(await api.get(`/customers?search=e2e-mona-${run}`));
    customers.push(found.items[0].id);
    await page.goto(`/customers/${found.items[0].id}`);
    await expect(page.getByRole("heading", { name: `Mona Test ${run}` })).toBeVisible();
    await expect(page.getByText("No forms assigned.")).toBeVisible();
  });

  test("imports customers, showing the row that's wrong first", async ({ page }) => {
    await page.goto("/customers");
    await page.getByRole("button", { name: "Import from Excel" }).click();
    const dialog = page.getByRole("heading", { name: "Import customers" }).locator("../..");
    await dialog.locator('input[type="file"]').setInputFiles(
      workbook([["email", "first_name", "last_name"], [`e2e-imp-${run}@example.com`, "Imp", "One"], ["broken", "Bad", "Row"]])
    );
    await dialog.getByRole("button", { name: "Check the file" }).click();
    await expect(dialog.getByText("1 problem to fix. Nothing was saved.")).toBeVisible();
    await expect(dialog.getByRole("cell", { name: "3", exact: true })).toBeVisible();

    await dialog.locator('input[type="file"]').setInputFiles(
      workbook([["email", "first_name", "last_name"], [`e2e-imp-${run}@example.com`, "Imp", "One"]])
    );
    await dialog.getByRole("button", { name: "Check the file" }).click();
    await expect(dialog.getByText("No problems found. Nothing has been saved yet.")).toBeVisible();
    await dialog.getByRole("button", { name: "Import 1 rows" }).click();
    await expect(page.getByText("Imported: 1 added, 0 changed.")).toBeVisible();
    const found = await ok(await api.get(`/customers?search=e2e-imp-${run}`));
    expect(found.total).toBe(1);
    customers.push(found.items[0].id);
  });

  test("picks a manager on the employee form and sees the reporting line", async ({ page }) => {
    await page.goto("/employees");
    const row = page.getByRole("row", { name: new RegExp(`sara ${run}`) });
    // earlier curl runs leave deactivated employees behind, so she may not be on the first ten
    const showAll = async () => {
      // loaded: the rows have their actions
      await expect(page.getByRole("button", { name: "Edit" }).first()).toBeVisible();
      const size = page.locator("select#items-per-page:visible");
      if (await size.isVisible()) await size.selectOption("100");
      await expect(row).toBeVisible();
    };
    await showAll();
    await row.getByRole("button", { name: "Edit" }).click();
    await page.locator("#emp-manager").click();
    await page.getByPlaceholder("Search by name or email").fill(`boss ${run}`);
    await page.getByRole("button", { name: new RegExp(`E2E boss ${run}`) }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect.poll(async () => (await ok(await api.get(`/employees/${sara}/chain`)))[0]?.id).toBe(boss);
    await page.reload();
    await showAll();
    await row.getByRole("button", { name: "Edit" }).click();
    await expect(page.getByText(`Reports to: E2E boss ${run}`)).toBeVisible();
  });

  test("assigns the form to a customer from the form page", async ({ page }) => {
    expect((await api.post(`/forms/${form.id}/deactivate`)).status()).toBe(200);
    await page.goto(`/form/${form.id}`);
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByPlaceholder("Name, email or phone").fill(`e2e-mona-${run}`);
    await page.getByRole("checkbox", { name: new RegExp(`Mona Test ${run}`) }).check();
    await page.getByRole("button", { name: "Assign 1 customer" }).click();
    await expect(page.getByText("1 assigned, 0 already were.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();
    expect((await api.post(`/forms/${form.id}/activate`)).status()).toBe(200);
  });
});

test.describe("respondents", () => {
  test("a customer answers through their personal link without typing details", async ({ browser }) => {
    const assigned = await ok(await api.get(`/forms/${form.id}/customer-assignments`));
    const mine = assigned.items.find((a: { customer_email: string }) => a.customer_email === `e2e-mona-${run}@example.com`);
    const context = await browser.newContext(); // signed out
    const page = await context.newPage();
    await page.goto(`/public/form/${form.public_token}?invite=${encodeURIComponent(mine.invite_token)}`);
    await expect(page.getByText(/Hi Mona, this form was sent to you/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your details" })).toHaveCount(0);
    await page.getByRole("radio").nth(3).check({ force: true });
    await page.getByRole("button", { name: "Submit" }).click();
    await expect.poll(async () => (await ok(await api.get(`/forms/${form.id}/customer-assignments?status=answered`))).total).toBe(1);
    customers.splice(customers.indexOf(mine.customer_id), 1); // they have a response now
    await context.close();
  });

  test("a branch link says who the response is about", async ({ browser }) => {
    const link = await ok(await api.post(`/forms/${form.id}/prefill-links`, { data: { subject_employee_id: sara } }), 201);
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`/public/form/${form.public_token}?prefill=${encodeURIComponent(link.token)}`);
    await expect(page.getByText(`About: E2E sara ${run}`)).toBeVisible();
    await context.close();
  });

  test.describe("signed-in employee", () => {
    test.use({ storageState: USERS.agent.storage });

    test("picks who the response is about", async ({ page }) => {
      await page.goto(`/exam/${form.id}`);
      await expect(page.getByText("Who and which branch is this about?")).toBeVisible();
      await page.getByRole("button", { name: "Choose…" }).click();
      await page.getByPlaceholder("Search").fill(`sara ${run}`);
      await page.getByRole("button", { name: new RegExp(`E2E sara ${run}`) }).click();
      await expect(page.getByRole("button", { name: `E2E sara ${run}` })).toBeVisible();
      const agent = await request.newContext({ baseURL: API_URL, storageState: USERS.agent.storage });
      const mine = await ok(await agent.get(`/submissions/mine?limit=50`));
      const draft = mine.items.find((s: { form_id: number }) => s.form_id === form.id);
      expect(draft.subject_employee_id).toBe(sara);
      await agent.delete(`/submissions/${draft.id}`).catch(() => {});
      await agent.dispose();
    });
  });
});
