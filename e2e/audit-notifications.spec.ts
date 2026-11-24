import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

import { API_URL, USERS, uniqueName } from "./users";

// E1.8 audit log and E1.9 notifications in the browser: the audit screen
// and its filters, a record's history on the record itself (Odoo-style),
// the bell, the notifications page, and who sees what. Needs cx-api on the
// seeded database with EMAIL_PROVIDERS=log (see audit-notifications-curl.sh
// for the API-level checks).

async function api(storage: string): Promise<APIRequestContext> {
  return request.newContext({ baseURL: API_URL, storageState: storage });
}

function modal(page: Page, title: string) {
  return page.locator("div.fixed").filter({ has: page.getByRole("heading", { name: title }) });
}

test.describe("organisation admin", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("finds the audit log in the menu, and filters it by severity and area", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Audit log" }).click();
    await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
    const rows = page.locator("tbody tr");
    await expect(rows.first()).toBeVisible();

    const filtered = page.waitForResponse((r) => r.url().includes("/audit/events") && r.url().includes("min_severity=warning"));
    await page.getByLabel("Severity").selectOption("warning");
    expect((await filtered).status()).toBe(200);
    const badges = page.locator("tbody tr td:nth-child(3) span");
    await expect(badges.first()).toBeVisible();
    for (const text of await badges.allInnerTexts()) {
      expect(["warning", "error", "critical"]).toContain(text.trim().toLowerCase());
    }

    const area = page.waitForResponse((r) => r.url().includes("action_prefix=role."));
    await page.getByLabel("Area").selectOption("role");
    await area;
    await expect(page.getByLabel("Event")).toContainText("Role permissions changed");
  });

  test("sees a role's change log in the audit log and on the role itself", async ({ page }) => {
    const admin = await api(USERS.orgAdmin.storage);
    const perms = await (await admin.get("/roles/permissions")).json();
    const formsRead = perms.find((p: { resource: string; action: string }) => p.resource === "forms" && p.action === "read");
    const unitsRead = perms.find((p: { resource: string; action: string }) => p.resource === "units" && p.action === "read");
    const name = uniqueName();
    const role = await (await admin.post("/roles", { data: { name, permission_ids: [formsRead.id] } })).json();
    await admin.patch(`/roles/${role.id}`, { data: { name: `${name} renamed` } });
    await admin.put(`/roles/${role.id}/permissions`, { data: { permission_ids: [formsRead.id, unitsRead.id] } });

    // in the audit log: click the record to see its history, expand an entry
    await page.goto("/audit");
    await page.getByLabel("Area").selectOption("role");
    const entry = page.locator("tbody tr", { hasText: "Role changed" }).filter({ hasText: `${name} renamed` }).first();
    await entry.getByRole("button", { name: `${name} renamed` }).click();
    await expect(page.getByText(`History of role ${name} renamed`)).toBeVisible();
    await expect(page.locator("tbody tr").filter({ hasText: "Role" })).toHaveCount(3);
    await page.locator("tbody tr", { hasText: "Role changed" }).click();
    await expect(page.getByText(name, { exact: true })).toBeVisible(); // the old name, struck through
    await page.locator("tbody tr", { hasText: "Role permissions changed" }).click();
    await expect(page.getByText("+ units:read")).toBeVisible();

    // on the role itself: the edit dialog has a History panel
    await page.goto("/roles");
    const row = page.locator("tbody tr", { hasText: `${name} renamed` });
    await row.getByTitle("Edit").click();
    const dialog = modal(page, "Edit Role");
    const history = dialog.getByTestId("record-history");
    const loaded = page.waitForResponse((r) => r.url().includes(`/audit/records/role/${role.id}`));
    await history.getByRole("button", { name: "History" }).click();
    expect((await loaded).status()).toBe(200);
    await expect(history.getByText("Role permissions changed")).toBeVisible();
    await expect(history.getByText("Changed", { exact: true })).toBeVisible();
    await expect(history.getByText("Created", { exact: true })).toBeVisible();
    await expect(history.getByText("+ units:read")).toBeVisible();
    await admin.dispose();
  });

  test("sees a form's history on the form page, with the publish and the answer key", async ({ page }) => {
    const admin = await api(USERS.orgAdmin.storage);
    const created = await (await admin.post("/forms", {
      data: {
        name: uniqueName(), type: "exam", submitter_type: ["employee"],
        fields: [{ question: "2 + 2?", type: "single_choice", options: ["4", "5"], right_answer: "4", score_weight: 1, order: 0 }],
      },
    })).json();
    const field = created.fields[0];
    await admin.patch(`/forms/${created.id}`, { data: { fields: [{ ...field, right_answer: "5" }] } });
    await admin.post(`/forms/${created.id}/publish`);

    await page.goto(`/form/${created.id}`);
    const history = page.getByTestId("record-history");
    await history.getByRole("button", { name: "History" }).click();
    await expect(history.getByText("Answer key changed")).toBeVisible();
    await expect(history.getByText("Form published (version 2)")).toBeVisible();
    await expect(history.getByText("Form published (version 1)")).toBeVisible();
    // the correct answer, old -> new, labelled with the question
    await expect(history.getByText("2 + 2? › Correct answer:")).toBeVisible();

    await admin.post(`/forms/${created.id}/deactivate`);
    await admin.delete(`/forms/${created.id}`);
    await admin.dispose();
  });

  test("gets a notification in the bell, opens it, and marks everything read", async ({ page }) => {
    const admin = await api(USERS.orgAdmin.storage);
    await admin.post("/notifications/read-all");
    await admin.post("/notifications/test", { data: { channels: ["in_app"] } });
    await admin.post("/notifications/test", { data: { channels: ["in_app"] } });

    await page.goto("/");
    const bell = page.getByTestId("notification-bell");
    await expect(bell).toHaveAccessibleName("Notifications, 2 unread");
    await bell.click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    await expect(panel.getByText("Test notification").first()).toBeVisible();

    // opening one marks it read and follows its link
    const read = page.waitForResponse((r) => r.url().includes("/notifications/") && r.url().endsWith("/read"));
    await panel.getByText("Test notification").first().click();
    expect((await read).status()).toBe(200);
    await page.waitForURL("**/profile");
    await expect(bell).toHaveAccessibleName("Notifications, 1 unread");

    await bell.click();
    await panel.getByRole("link", { name: "See all notifications" }).click();
    await page.waitForURL("**/notifications");
    await expect(page.getByText("1 unread")).toBeVisible();
    await page.getByRole("button", { name: "Mark all read" }).click();
    await expect(page.getByText("0 unread")).toBeVisible();
    await expect(bell).toHaveAccessibleName("Notifications");
    await admin.dispose();
  });

  test("checks the channels and sends a test from the notifications page", async ({ page }) => {
    await page.goto("/notifications");
    const channels = page.locator("section", { has: page.getByRole("heading", { name: "Channels" }) });
    await expect(channels.locator("tr", { hasText: "Email" })).toContainText("On");
    await expect(channels.locator("tr", { hasText: "WhatsApp" })).toContainText("Off");
    // email only: an in-app test would land in the bell the test above counts
    await channels.getByLabel("Test In-app").uncheck();
    await channels.getByLabel("Test Email").check();
    const sent = page.waitForResponse((r) => r.url().endsWith("/notifications/test"));
    await page.getByRole("button", { name: "Send me a test" }).click();
    const res = await sent;
    expect(res.status()).toBe(200);
    expect(res.request().postDataJSON()).toEqual({ channels: ["email"] });
    await expect(page.getByText("Test sent")).toBeVisible();
    await expect(channels.locator("tr", { hasText: "Email" })).toContainText("sent via log");
  });

  test("on a phone, the audit table scrolls sideways and the bell fits the screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/audit");
    await expect(page.locator("tbody tr").first()).toBeVisible();
    const scroller = page.locator("div.overflow-x-auto").filter({ has: page.locator("table") }).first();
    const { scrollWidth, clientWidth } = await scroller.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(scrollWidth).toBeGreaterThan(clientWidth);
    // the page itself doesn't scroll sideways: only the table does
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByTestId("notification-bell").click();
    const box = await page.getByRole("dialog", { name: "Notifications" }).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  });
});

test.describe("history in every record's dialog", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  async function openHistory(page: Page, dialogTitle: string, entityPath: string) {
    const history = modal(page, dialogTitle).getByTestId("record-history");
    const loaded = page.waitForResponse((r) => r.url().includes(`/audit/records/${entityPath}`));
    await history.getByRole("button", { name: "History" }).click();
    expect((await loaded).status()).toBe(200);
    return history;
  }

  test("an employee's dialog shows their role change, and hides personal data", async ({ page }) => {
    const admin = await api(USERS.orgAdmin.storage);
    const me = await (await admin.get("/auth/me")).json();
    const roles = (await (await admin.get("/roles?limit=50")).json()).items as { id: number; name: string }[];
    const agentRole = roles.find((r) => r.name === "agent")!;
    const managerRole = roles.find((r) => r.name === "manager")!;
    const stamp = Date.now();
    // "Aaudit" sorts first by last name, so the row is on page 1
    const created = await admin.post("/employees", {
      data: {
        first_name: "History", last_name: `Aaudit${stamp}`, username: `e2e_history_${stamp}`,
        email: `e2e-history-${stamp}@example.com`, password: "Password123!", unit_id: me.unit_id,
        role_id: agentRole.id, phone: "+201000000001",
      },
    });
    expect(created.status()).toBe(201);
    const employee = await created.json();
    try {
      await admin.patch(`/employees/${employee.id}`, { data: { role_id: managerRole.id, phone: "+201000000002" } });

      await page.goto("/employees");
      await page.locator("tbody tr", { hasText: `Aaudit${stamp}` }).getByTitle("Edit").click();
      const history = await openHistory(page, "Edit Employee", `employee/${employee.id}`);
      // the change, newest first: role old -> new (by name), phone hidden
      const changed = history.locator("li").filter({ has: page.getByText("Changed", { exact: true }) });
      await expect(changed.getByText("Role:")).toBeVisible();
      await expect(changed.getByText("agent", { exact: true })).toBeVisible();
      await expect(changed.getByText("manager", { exact: true })).toBeVisible();
      await expect(changed.getByText("Phone:")).toBeVisible();
      await expect(changed.getByText("changed (value not shown)")).toBeVisible();
      await expect(history).not.toContainText("+20100000000");
      await expect(history.getByText("Created", { exact: true })).toBeVisible();
    } finally {
      await admin.delete(`/employees/${employee.id}`);
      await admin.dispose();
    }
  });

  test("a unit's dialog shows its rename", async ({ page }) => {
    const admin = await api(USERS.orgAdmin.storage);
    const me = await (await admin.get("/auth/me")).json();
    const name = uniqueName();
    const created = await admin.post("/units", {
      data: { name, type: "branch", is_active: true, organisation_id: me.organisation_id },
    });
    expect(created.status()).toBe(201);
    const unit = await created.json();
    try {
      await admin.patch(`/units/${unit.id}`, { data: { name: `${name} renamed` } });

      await page.goto("/organisation");
      await page.locator("tbody tr", { hasText: "Acme Corp" }).getByTitle("Manage Units").click();
      // a root unit: shown without expanding the tree
      const node = page.locator("div.group", { hasText: `${name} renamed` }).first();
      await node.getByRole("button", { name: "Edit" }).click();
      const history = await openHistory(page, "Edit Unit", `unit/${unit.id}`);
      const changed = history.locator("li").filter({ has: page.getByText("Changed", { exact: true }) });
      await expect(changed.getByText("Name:")).toBeVisible();
      await expect(changed.getByText(name, { exact: true })).toBeVisible(); // the old name
      await expect(changed.getByText(`${name} renamed`, { exact: true })).toBeVisible();
      await expect(history.getByText("Created", { exact: true })).toBeVisible();
    } finally {
      await admin.delete(`/units/${unit.id}`);
      await admin.dispose();
    }
  });

  test("the organisation's dialog shows its own changes", async ({ page }) => {
    const admin = await api(USERS.orgAdmin.storage);
    const me = await (await admin.get("/auth/me")).json();
    const org = await (await admin.get(`/organisations/${me.organisation_id}`)).json();
    const industry = `E2E industry ${Date.now()}`;
    expect((await admin.patch(`/organisations/${org.id}`, { data: { industry } })).status()).toBe(200);
    try {
      await page.goto("/organisation");
      await page.locator("tbody tr", { hasText: org.name }).getByTitle("Edit").click();
      const history = await openHistory(page, "Edit Organisation", `organisation/${org.id}`);
      await expect(history.getByText("Industry:").first()).toBeVisible();
      await expect(history.getByText(industry, { exact: true }).first()).toBeVisible();
    } finally {
      await admin.patch(`/organisations/${org.id}`, { data: { industry: org.industry } });
      await admin.dispose();
    }
  });
});

test.describe("at phone width", () => {
  test.use({ storageState: USERS.orgAdmin.storage, viewport: { width: 390, height: 844 } });

  async function noSidewaysPageScroll(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }

  test("the notifications page fits, and its channels table scrolls", async ({ page }) => {
    const admin = await api(USERS.orgAdmin.storage);
    await admin.post("/notifications/test", { data: { channels: ["in_app"] } });
    await admin.dispose();

    await page.goto("/notifications");
    await expect(page.getByText("Test notification").first()).toBeVisible();
    const channels = page.locator("section", { has: page.getByRole("heading", { name: "Channels" }) });
    await expect(channels.locator("tbody tr").first()).toBeVisible();
    await noSidewaysPageScroll(page);
    const scroller = channels.locator("div.overflow-x-auto");
    const { scrollWidth, clientWidth } = await scroller.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(scrollWidth).toBeGreaterThan(clientWidth);
    // the mark-read button of each notification is on screen
    const box = await page.getByRole("button", { name: /Mark as (read|unread)/ }).first().boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  });

  test("a record's history fits the screen, long values wrap", async ({ page }) => {
    const admin = await api(USERS.orgAdmin.storage);
    const long = `E2E ${"very-long-description-without-spaces-".repeat(6)}`;
    const created = await (await admin.post("/forms", {
      data: { name: uniqueName(), type: "questionnaire", submitter_type: ["employee"], is_active: false,
        fields: [{ question: "Q", type: "text", order: 0 }] },
    })).json();
    try {
      await admin.patch(`/forms/${created.id}`, { data: { description: long } });
      await page.goto(`/form/${created.id}`);
      const history = page.getByTestId("record-history");
      await history.getByRole("button", { name: "History" }).click();
      await expect(history.getByText("Description:")).toBeVisible();
      await noSidewaysPageScroll(page);
      const box = await history.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    } finally {
      await admin.delete(`/forms/${created.id}`);
      await admin.dispose();
    }
  });
});

test.describe("agent", () => {
  test.use({ storageState: USERS.agent.storage });

  test("has no audit log, but has a bell and no channel settings", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("notification-bell")).toBeVisible();
    await expect(page.getByRole("link", { name: "Audit log" })).toHaveCount(0);
    await page.goto("/audit");
    await expect(page.getByRole("heading", { name: "Audit log" })).toHaveCount(0);
    await page.goto("/notifications");
    await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Channels" })).toHaveCount(0);
  });

  test("sees that a form's answer key changed, but not the answers", async () => {
    const admin = await api(USERS.orgAdmin.storage);
    const agent = await api(USERS.agent.storage);
    const created = await (await admin.post("/forms", {
      data: {
        name: uniqueName(), type: "exam", submitter_type: ["employee"],
        fields: [{ question: "Secret?", type: "single_choice", options: ["yes", "no"], right_answer: "yes", score_weight: 1, order: 0 }],
      },
    })).json();
    await admin.patch(`/forms/${created.id}`, { data: { fields: [{ ...created.fields[0], right_answer: "no" }] } });
    await admin.post(`/forms/${created.id}/publish`);

    const res = await agent.get(`/audit/records/form/${created.id}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    const key = body.items.find((e: { action: string }) => e.action === "form.answer_key_changed");
    expect(key.changes.every((c: { kind: string }) => c.kind === "hidden")).toBe(true);
    expect(JSON.stringify(body)).not.toContain('"no"');

    await admin.post(`/forms/${created.id}/deactivate`);
    await admin.delete(`/forms/${created.id}`);
    await admin.dispose();
    await agent.dispose();
  });
});
