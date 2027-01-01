import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { test, type Locator, type Page } from "@playwright/test";

import arCommon from "../messages/ar/common.json";
import arOrganisation from "../messages/ar/organisation.json";
import enCommon from "../messages/en/common.json";
import enOrganisation from "../messages/en/organisation.json";
import enSettings from "../messages/en/workflowSettings.json";
import { expectNoSidewaysScroll, ok } from "./forms-e29";
import { AGAIN, answerTo, expect, filled, World } from "./workflows-e37";

// E4.2a in the browser: the unit picker of the business calendar panel. A unit
// is given its own calendar, saved, left with unsaved edits, and returned to
// the organisation's. The API's rules are in e2e/business-calendar-curl.sh.
//
// All in throwaway organisations (the isolation fixture, tag e42acal).

// the tests share one fixture: side by side, each would remove the other's
test.describe.configure({ mode: "serial" });
test.setTimeout(3 * 60_000);

// e2e:isolation --remove leaves these; only for organisations that are gone
const FORGET_EVENTS = `
import sys
from sqlalchemy import bindparam, text
from db import system_session
with system_session() as db:
    db.execute(text(
        "DELETE FROM event_outbox e WHERE e.organisation_id IN :ids "
        "AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = e.organisation_id)"
    ).bindparams(bindparam("ids", expanding=True)), {"ids": [int(a) for a in sys.argv[1:]]})
    db.commit()
`;

async function forgetEvents(...ids: number[]): Promise<void> {
  const api = path.resolve(__dirname, "../../cx-api");
  const python = process.env.E2E_API_PYTHON
    ?? path.join(api, process.platform === "win32" ? "venv/Scripts/python.exe" : "venv/bin/python");
  await promisify(execFile)(python, ["-c", FORGET_EVENTS, ...ids.map(String)], { cwd: api, timeout: 120_000 });
}

const C = enOrganisation.calendar;
let world: World;
let unit: { id: number; name: string };

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  world = await World.open(browser, "e42acal");
  unit = await ok(await world.admin.api.post("/units", {
    data: { name: `Harbour ${world.run}`, type: "department", organisation_id: world.fx.A.org_id, parent_unit_id: world.fx.A.unit_id },
  }), 201);
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(5 * 60_000);
  if (!world) return;
  await world.remove();
  await forgetEvents(world.fx.A.org_id, world.fx.B.org_id);
});

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const calendar = async (unitId?: number) =>
  ok(await world.admin.api.get(unitId ? `/business-calendar?unit_id=${unitId}` : "/business-calendar", AGAIN));

test("gives a unit its own calendar, asks before dropping edits, and returns it", async () => {
  const organisation = await calendar();
  const page = await world.page(world.admin, "/organisation");
  const panel = page.getByRole("region", { name: C.title, exact: true });
  const from = panel.getByLabel(C.from, { exact: true });
  const save = button(panel, enCommon.save);
  await expect(from).toHaveValue(organisation.work_start);

  await panel.locator("#calendar-unit").click();
  await panel.getByRole("searchbox", { name: enSettings.picker.search }).fill(unit.name);
  await button(panel, unit.name).click();
  await expect(panel.getByRole("status").filter({ hasText: filled(C.inherited, { unit: unit.name }) })).toBeVisible();
  await expect(from).toBeDisabled();
  await expect(save).toBeDisabled();

  await button(panel, C.giveOwn).click();
  await expect(panel.getByText(filled(C.giving, { unit: unit.name }))).toBeVisible();
  await expect(from).toHaveValue(organisation.work_start);
  await from.fill("07:30");
  await save.click();
  await expect(page.getByText(C.saved)).toBeVisible();
  expect(await calendar(unit.id)).toMatchObject({ unit_id: unit.id, inherited: false, work_start: "07:30" });
  expect((await calendar()).work_start).toBe(organisation.work_start);
  await expect(button(panel, unit.name)).toHaveAttribute("aria-pressed", "true");

  // leaving with an edit asks first: kept, then dropped
  await from.fill("06:00");
  await button(panel, enSettings.picker.clear).click();
  await answerTo(page, C.discardTitle, enCommon.cancel).click();
  // asked again only once the first question has left
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(from).toHaveValue("06:00");
  await button(panel, enSettings.picker.clear).click();
  await answerTo(page, C.discardTitle, C.discard).click();
  await expect(from).toHaveValue(organisation.work_start);
  await expect(button(panel, C.useOrganisation)).toHaveCount(0);

  // back by its shortcut
  await button(panel, unit.name).click();
  await expect(from).toHaveValue("07:30");
  await button(panel, C.useOrganisation).click();
  await answerTo(page, C.useOrganisationTitle, C.useOrganisation).click();
  await expect(page.getByText(filled(C.removed, { unit: unit.name }))).toBeVisible();
  await expect(from).toHaveValue(organisation.work_start);
  await expect(from).toBeDisabled();
  expect(await calendar(unit.id)).toMatchObject({ inherited: true, work_start: organisation.work_start });
});

test("shows the unit picker in Arabic on a phone", async () => {
  const A = arOrganisation.calendar;
  const page = await world.page(world.admin, "/organisation", { lang: "ar", size: "phone" });
  const panel = page.getByRole("region", { name: A.title, exact: true });
  await panel.locator("#calendar-unit").click();
  await panel.getByRole("searchbox").fill(unit.name);
  await button(panel, unit.name).click();
  await expect(panel.getByText(filled(A.inherited, { unit: unit.name }))).toBeVisible();
  await button(panel, A.giveOwn).click();
  await button(panel, arCommon.cancel).click();
  await expect(button(panel, A.giveOwn)).toBeVisible();
  await expectNoSidewaysScroll(page, "the unit calendar");
});
