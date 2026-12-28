import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import enCommon from "../messages/en/common.json";
import enEmployees from "../messages/en/employees.json";
import enOrganisation from "../messages/en/organisation.json";
import enRoles from "../messages/en/roles.json";
import enTable from "../messages/en/table.json";
import { ok } from "./forms-e29";
import { createIsolationFixture, removeIsolationFixture, signedIn, type IsoFixture } from "./isolation-fixture";
import { API_URL, PASSWORD } from "./users";

// The admin screens that create and change things, driven through the real
// pages, each checked in the API afterwards:
//   - /roles: add a role with permissions, change them, delete it
//   - /organisation: add a unit; employees: add one with that role and unit
//   - /organisation panels: retention, the Slack webhook, an Odoo connection
// All of it in a throwaway organisation (the isolation fixture, tag gapsui),
// so the seeded one keeps its settings. The API side of the panels is in
// e2e/e210-retention-curl.sh, e210-slack-curl.sh and e210-connectors-curl.sh;
// of roles, employees and units in e2e/gaps-admin-curl.sh.

test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);
test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });

const TAG = "gapsui";
const run = Date.now();
const ROLE = `Gap reviewer ${run}`;
const UNIT = `Gap unit ${run}`;
// a top-level unit: outside the admin's own unit, so no employee of theirs can go there
const TOP_UNIT = `Gap top unit ${run}`;
const EMP = { first: "Gina", last: `Gap${run}`, username: `gapsui_${run}`, email: `gapsui-${run}@example.com` };
const CONNECTION = `Gap Odoo ${run}`;
const R = enOrganisation.retention;
const S = enOrganisation.slack;
const C = enOrganisation.connectors;

type Perm = { id: number; resource: string; action: string };
type Role = { id: number; name: string; permission_ids?: number[]; permissions?: { id: number }[] };
type Named = { id: number; name: string; email?: string; role_id?: number | null; unit_name?: string | null };
type Conn = { id: number; name: string; provider: string; url: string; enabled: boolean };
type ProviderInfo = { key: string };
const itemsOf = <T,>(body: { items?: T[] } | T[]): T[] => (Array.isArray(body) ? body : (body.items ?? []));

let fx: IsoFixture;
let A: APIRequestContext;

test.beforeAll(async () => {
  fx = createIsolationFixture(TAG);
  A = await signedIn(fx.A.email);
});

test.afterAll(async () => {
  await A?.dispose();
  if (fx) removeIsolationFixture(TAG);
});

// The app keeps 5 sessions per person, and the oldest ends at the sixth sign-in.
// Every test signs in again (its token must cover what the last one made), so
// the earlier sessions are ended first, the API client's too, which then
// signs in again: this test's own API session is never the oldest one left.
async function signIn(page: Page) {
  await A.post("/auth/logout-all").catch(() => undefined);
  await A.dispose();
  await page.goto("/login");
  await page.getByLabel("Email address").fill(fx.A.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Login" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  A = await signedIn(fx.A.email);
}

/** A dialog of the page's own Modal (a fixed overlay with a heading). */
const modal = (page: Page, title: string): Locator =>
  page.locator("div.fixed").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

/** Confirms a showConfirmToast question with its non-cancel button. */
async function confirm(page: Page, title: string) {
  const dialog = page.getByRole("alertdialog", { name: title });
  await dialog.getByRole("button").filter({ hasNotText: enCommon.cancel }).first().click();
}

/** The permission ids of the catalogue for these resource:action names. */
async function permissionIds(names: string[]): Promise<number[]> {
  const body = await ok(await A.get("/roles/permissions"));
  const all = itemsOf<Perm>(body);
  return names.map((n) => {
    const [resource, action] = n.split(":");
    const p = all.find((x) => x.resource === resource && x.action === action);
    if (!p) throw new Error(`no permission ${n}`);
    return p.id;
  });
}

async function roleNamed(name: string): Promise<Role | undefined> {
  const body = await ok(await A.get("/roles?limit=200"));
  return itemsOf<Role>(body).find((r) => r.name === name);
}

/** Ticks one action of one resource in the role dialog's permission picker. */
async function tick(dialog: Locator, resource: string, action: string) {
  const group = dialog.locator("div.p-2").filter({ has: dialog.page().getByText(resource, { exact: true }) });
  await group.locator("label").filter({ hasText: new RegExp(`^${action}$`) }).locator("input").click();
}

test.describe("roles, units and employees", () => {
  test("a role is added with permissions, changed, and kept", async ({ page }) => {
    await signIn(page);
    await page.goto("/roles");
    await page.getByRole("button", { name: enRoles.addRole }).click();
    const add = modal(page, enRoles.addRole);
    await add.locator('input[type="text"]').first().fill(ROLE);
    await tick(add, "forms", "read");
    await tick(add, "submissions", "read");
    await add.getByRole("button", { name: enCommon.create, exact: true }).click();
    await expect(page.getByText(enRoles.roleCreated)).toBeVisible();

    const role = (await roleNamed(ROLE))!;
    expect(role, "the role is in the API").toBeTruthy();
    const detail = await ok(await A.get(`/roles/${role.id}`));
    const [formsRead, subsRead, unitsRead] = await permissionIds(["forms:read", "submissions:read", "units:read"]);
    const ids = (d: Role): number[] => (d.permission_ids ?? (d.permissions ?? []).map((p) => p.id)).slice().sort();
    expect(ids(detail)).toEqual([formsRead, subsRead].sort());

    // changed in the edit dialog: one more permission
    await page.locator("tbody tr", { hasText: ROLE }).getByTitle(enTable.edit).click();
    const edit = modal(page, enRoles.editRole);
    await expect(edit.getByText(enCommon.loading)).toHaveCount(0);
    await tick(edit, "units", "read");
    await edit.getByRole("button", { name: enCommon.save, exact: true }).click();
    await expect(page.getByText(enRoles.roleUpdated)).toBeVisible();
    expect(ids(await ok(await A.get(`/roles/${role.id}`)))).toEqual([formsRead, subsRead, unitsRead].sort());
  });

  test("a unit is added on the Organisation page, under the admin's own unit", async ({ page }) => {
    const home = await ok(await A.get(`/units/${fx.A.unit_id}`));
    await signIn(page);
    await page.goto("/organisation");
    await page.locator("tbody tr").first().getByTitle(enTable.manageUnits).click();
    await page.getByRole("button", { name: enOrganisation.addUnitButton }).click();
    const add = modal(page, enOrganisation.addUnit);
    await add.locator('input[type="text"]').first().fill(UNIT);
    await add
      .locator("div", { has: page.locator("label", { hasText: enOrganisation.fields.parentUnit }) })
      .locator("select")
      .last()
      .selectOption({ label: home.name });
    await add.getByRole("button", { name: enCommon.create, exact: true }).click();
    await expect(page.getByText(enOrganisation.unitCreated)).toBeVisible();

    const units = await ok(await A.get(`/units?organisation_id=${fx.A.org_id}&limit=200`));
    const made = itemsOf<Named & { parent_unit_id?: number | null }>(units).find((u) => u.name === UNIT);
    expect(made, "the unit is in the API").toBeTruthy();
    expect(made?.parent_unit_id).toBe(fx.A.unit_id);
    await ok(await A.post("/units", { data: { name: TOP_UNIT, organisation_id: fx.A.org_id } }), 201);
  });

  test("an employee is added with that role and unit, and can sign in", async ({ page }) => {
    // a fresh sign-in: the token lists the units made in the test before
    await signIn(page);
    await page.goto("/employees");
    await page.getByRole("button", { name: enEmployees.add }).click();
    const add = modal(page, enEmployees.add);
    const text = add.locator('input[type="text"]');
    await text.nth(0).fill(EMP.first);
    await text.nth(1).fill(EMP.last);
    await text.nth(2).fill(EMP.username);
    await add.locator('input[type="email"]').fill(EMP.email);
    await add.locator('input[type="password"]').fill(PASSWORD);
    // only units the admin can put people in: theirs and those under it
    const unitSelect = add.locator("select").nth(1);
    await expect(unitSelect.locator("option", { hasText: UNIT })).toHaveCount(1);
    await expect(unitSelect.locator("option", { hasText: TOP_UNIT })).toHaveCount(0);
    await expect(add.getByText(enEmployees.fields.unitHint)).toBeVisible();
    await add.locator("select").nth(0).selectOption({ label: ROLE });
    await add.locator("select").nth(1).selectOption({ label: UNIT });
    await add.getByRole("button", { name: enCommon.create, exact: true }).click();
    await expect(add).toHaveCount(0);
    await expect(page.locator("tbody tr", { hasText: EMP.last })).toBeVisible();

    // the API session was signed in before the unit existed: sign in again so its
    // token covers the new unit (the employees list is limited to the admin's units)
    await A.dispose();
    A = await signedIn(fx.A.email);
    const list = await ok(await A.get("/employees?limit=200"));
    const made = itemsOf<Named>(list).find((e) => e.email === EMP.email);
    expect(made, "the employee is in the API").toBeTruthy();
    expect(made?.role_id).toBe((await roleNamed(ROLE))?.id);
    expect(made?.unit_name ?? "").toBe(UNIT);

    // they really can sign in, and hold only the role's permissions
    const them = await signedIn(EMP.email);
    const session = await ok(await them.get("/auth/session"));
    expect(JSON.stringify(session)).toContain("submissions:read");
    expect(JSON.stringify(session)).not.toContain("roles:create");
    expect((await them.get("/roles")).status()).toBe(403);
    await them.dispose();
  });

  test("a role nobody holds is deleted from the list", async ({ page }) => {
    // the employee holds ROLE, so a second, unused role is made and deleted
    const spare = `Gap spare ${run}`;
    await ok(await A.post("/roles", { data: { name: spare, permission_ids: await permissionIds(["forms:read"]) } }), 201);
    await signIn(page);
    await page.goto("/roles");
    await page.locator("tbody tr", { hasText: spare }).getByTitle(enTable.delete).click();
    await confirm(page, enRoles.deleteRoleTitle);
    await expect(page.getByText(enRoles.roleDeleted)).toBeVisible();
    expect(await roleNamed(spare)).toBeUndefined();
  });
});

test.describe("organisation panels", () => {
  test("retention is saved after asking, and can be set back to for ever", async ({ page }) => {
    await signIn(page);
    await page.goto("/organisation");
    const panel = page.getByRole("region", { name: R.title });
    const days = panel.locator("label", { hasText: R.days }).locator("input");
    await days.fill("10");
    await expect(panel.getByText(R.range.replace("{min}", "30").replace("{max}", "36500"))).toBeVisible();
    await expect(panel.getByRole("button", { name: enCommon.save })).toBeDisabled();

    await days.fill("400");
    await panel.locator("label", { hasText: R.action }).locator("select").selectOption("delete");
    await panel.getByRole("button", { name: enCommon.save }).click();
    await expect(page.getByText(R.confirmDelete.replace("{days}", "400"))).toBeVisible();
    await confirm(page, R.confirmTitle);
    await expect(page.getByText(R.saved)).toBeVisible();
    expect(await ok(await A.get("/retention/settings"))).toMatchObject({ retention_days: 400, retention_action: "delete" });

    // a reload shows what is stored
    await page.reload();
    await expect(page.getByRole("region", { name: R.title }).locator("label", { hasText: R.days }).locator("input")).toHaveValue("400");

    // empty is for ever, saved without asking
    await page.getByRole("region", { name: R.title }).locator("label", { hasText: R.days }).locator("input").fill("");
    await page.getByRole("region", { name: R.title }).getByRole("button", { name: enCommon.save }).click();
    await expect(page.getByText(R.saved)).toBeVisible();
    expect((await ok(await A.get("/retention/settings"))).retention_days).toBeNull();
  });

  test("a Slack webhook is saved, shown masked, tested and removed", async ({ page }) => {
    const before = await A.get("/slack");
    test.skip(before.status() !== 200, `Slack isn't set up on this API (${before.status()})`);
    await signIn(page);
    await page.goto("/organisation");
    const panel = page.getByRole("region", { name: S.title });
    await expect(panel.getByText(S.none)).toBeVisible();

    const hook = `https://hooks.slack.com/services/T0GAPS/B0GAPS/${run}secret`;
    await panel.locator('input[type="url"]').fill(hook);
    await panel.getByRole("button", { name: enCommon.save }).click();
    await expect(page.getByText(S.saved)).toBeVisible();
    const stored = await ok(await A.get("/slack"));
    expect(stored.configured).toBe(true);
    expect(JSON.stringify(stored)).not.toContain(`${run}secret`); // never read back
    await expect(panel.getByText(/Webhook set:/)).toBeVisible();
    await expect(panel.getByText(`${run}secret`)).toHaveCount(0);

    // the test message is answered here: the webhook isn't a real one
    await page.route("**/slack/test", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) })
    );
    await panel.getByRole("button", { name: S.test }).click();
    // with the channel off on this server a good test says that real messages won't arrive (E10)
    await expect(page.getByText(stored.channel_on ? S.testOk : S.testOkOff, { exact: true })).toBeVisible();
    await expect(panel.getByText(S.channelOff)).toHaveCount(stored.channel_on ? 0 : 1);

    await panel.getByRole("button", { name: enCommon.remove }).click();
    await confirm(page, S.clearTitle);
    await expect(page.getByText(S.cleared)).toBeVisible();
    expect((await ok(await A.get("/slack"))).configured).toBe(false);
  });

  test("a Slack setting that can't be loaded is told, and can be asked for again", async ({ page }) => {
    const before = await A.get("/slack");
    test.skip(before.status() !== 200, `Slack isn't set up on this API (${before.status()})`);
    await signIn(page);
    await page.route(`${API_URL}/slack`, (route) => route.fulfill({ status: 500, json: { detail: "The server fell over" } }));
    await page.goto("/organisation");
    const panel = page.getByRole("region", { name: S.title });
    const again = panel.getByRole("button", { name: enCommon.retry, exact: true });
    await expect(panel.getByText(S.loadFailed)).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText(enCommon.loading)).toHaveCount(0);
    await expect(panel.getByText(S.none)).toHaveCount(0); // not the same as "not set"

    await page.unroute(`${API_URL}/slack`);
    await again.click();
    await expect(panel.getByText(S.none)).toBeVisible();
    await expect(panel.getByText(S.loadFailed)).toHaveCount(0);
    await expect(again).toHaveCount(0);
  });

  test("an Odoo connection is added, turned off and removed", async ({ page }) => {
    const providers = await A.get("/connectors/providers");
    const list: ProviderInfo[] = providers.status() === 200 ? await providers.json() : [];
    test.skip(!list.some((p) => p.key === "odoo"), `connections aren't set up on this API (${providers.status()})`);
    await signIn(page);
    await page.goto("/organisation");
    const panel = page.getByRole("region", { name: C.title });
    await expect(panel.getByText(C.empty)).toBeVisible();

    await panel.getByRole("button", { name: C.new }).click();
    await panel.locator("label").filter({ hasText: /^System/ }).locator("select").selectOption("odoo");
    const input = (label: RegExp) => panel.locator("label").filter({ hasText: label }).locator("input");
    await input(/^Name/).fill(CONNECTION);
    await input(/^Address/).fill("https://www.odoo.com");
    await input(/^API key/).fill(`gap-key-${run}`);
    await input(/^Database/).fill("gaps");
    await input(/^Login \(email\)/).fill("gaps@example.com");
    await panel.getByRole("button", { name: enCommon.save, exact: true }).click();
    await expect(page.getByText(C.added)).toBeVisible();

    const item = panel.getByTestId("connection").filter({ hasText: CONNECTION });
    await expect(item.getByText(C.notTested)).toBeVisible();
    await expect(item).not.toContainText(`gap-key-${run}`); // the key is masked
    const conns = async (): Promise<Conn[]> => ok(await A.get("/connectors"));
    const made = (await conns()).find((c) => c.name === CONNECTION)!;
    expect(made).toMatchObject({ provider: "odoo", url: "https://www.odoo.com", enabled: true });
    expect(JSON.stringify(made)).not.toContain(`gap-key-${run}`);

    await item.getByRole("button", { name: C.turnOff }).click();
    // exact: "Off" also matches the "Turn off" button, which is visible before the save lands
    await expect(item.getByText(C.off, { exact: true })).toBeVisible();
    expect((await conns()).find((c) => c.id === made.id)?.enabled).toBe(false);

    await item.getByRole("button", { name: C.delete.replace("{name}", CONNECTION) }).click();
    await confirm(page, C.deleteTitle);
    await expect(page.getByText(C.deleted)).toBeVisible();
    expect((await conns()).some((c) => c.id === made.id)).toBe(false);
  });
});
