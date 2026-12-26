import { test, type Locator, type Page } from "@playwright/test";

import enNavigation from "../messages/en/navigation.json";
import enNotifications from "../messages/en/notifications.json";
import type { NodeType } from "../dto/workflow/document";
import { complaints, ok, refused, type MadeForm } from "./forms-e29";
import {
  answersTo, answerTo, canvasOf, documentOf, dragBy, draw, expect, expectSaved, filled, lineOf, linesOf, loseAnswers,
  node, panelOf, pick, stepNamed, stepOf, TEXT, wayOut, World, type Person,
} from "./workflows-e37";
import { API_URL } from "./users";

// E3.7 in the browser: the workflow list and the builder. The first test is
// Release 1's gate: a person draws the whole leave workflow without code and
// publishes it. What the API does with a workflow is in e2e/workflows-curl.sh,
// what the engine does with it in e2e/workflow-engine-curl.sh, and the checks
// of single settings in cx-api/tests.
//
// All in throwaway organisations (the isolation fixture, tag e37builder).

// one worker, but each test stands alone: a failure doesn't skip the others
test.describe.configure({ mode: "default" });
test.setTimeout(2 * 60_000);

const { canvas: C, settings: S, workflows: W, common: COMMON, logic: L } = TEXT.en;

let world: World;
let leave: MadeForm;
let plain: MadeForm;
let hr: string; // the role's name
let hrId: number;
let reader: Person; // workflows:read and nothing else
let nobody: Person;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  world = await World.open(browser, "e37builder");
  hr = `HR ${world.run}`;
  hrId = await world.role(hr);
  reader = await world.hire("Rana", "Reader", { role_id: await world.role(`Reader ${world.run}`, ["workflows:read"]) });
  nobody = await world.hire("Nader", "Nobody");
  leave = await world.form({
    name: `Leave request ${world.run}`,
    fields: [
      { key: "start_date", question: "First day", type: "date", is_required: true, order: 0 },
      { key: "end_date", question: "Last day", type: "date", is_required: true, order: 1 },
      { key: "reason", question: "Reason", type: "long_text", order: 2 },
    ],
  });
  plain = await world.form({ name: `Plain ${world.run}`, fields: [{ key: "days", question: "Days", type: "number", order: 0 }] });
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(3 * 60_000);
  await world?.remove();
});

/** The settings of a step, by clicking it on the canvas. "typed": its name, when it is shown by its type's. */
async function open(page: Page, type: NodeType, name: string, typed = name): Promise<Locator> {
  await stepOf(page, type, name).click();
  return settingsOf(page, type, typed);
}

async function settingsOf(page: Page, type: NodeType, name: string): Promise<Locator> {
  const settings = panelOf(page).getByRole("region", { name: filled(S.label, { type: W.nodeType[type] }), exact: true });
  await expect(settings.getByLabel(S.name, { exact: true })).toHaveValue(name);
  return settings;
}

/** The first person of a list of people, just added. */
async function addPerson(settings: Locator, list: string): Promise<Locator> {
  const people = settings.getByRole("group", { name: list, exact: true });
  await people.getByRole("button", { name: S.people.add, exact: true }).click();
  return people.getByRole("group", { name: filled(S.people.person, { number: 1 }), exact: true });
}

const nameField = (page: Page) => page.getByRole("textbox", { name: C.header.name, exact: true });
const publishButton = (page: Page) => page.getByRole("button", { name: C.header.publish, exact: true });

/** Request, then Finish: the smallest that can be published. */
const smallDocument = (end = "Finish") => documentOf(
  [node("t", "trigger", "Request", { form_id: plain.id }), node("end", "end", end)], [["t", "next", "end"]],
);

async function openEditor(id: number, who: Person = world.admin): Promise<Page> {
  const page = await world.page(who, `/workflow/${id}`);
  await expect(canvasOf(page)).toBeVisible();
  return page;
}

test("draws the leave workflow with the mouse, without code, and publishes it", async () => {
  test.setTimeout(5 * 60_000);
  const page = await world.page(world.admin, "/workflow");
  const quiet = complaints(page);
  const name = `Leave ${world.run}`;
  await page.getByRole("button", { name: W.list.new }).click();
  const dialog = page.getByRole("dialog", { name: W.list.create.title });
  await dialog.getByLabel(W.list.create.name, { exact: true }).fill(name);
  await dialog.getByRole("button", { name: W.list.create.submit, exact: true }).click();
  await page.waitForURL(/\/workflow\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split("/").pop());

  // it starts with a trigger above an end, in the middle of the canvas
  const canvas = canvasOf(page);
  await expect(stepOf(page, "trigger", W.nodeType.trigger)).toBeVisible();
  const box = (await canvas.boundingBox())!;
  /** Drags a kind of step from the palette to this far from the middle, and names it. */
  const drop = async (type: NodeType, called: string, dx: number, dy: number): Promise<Locator> => {
    await page.getByRole("button", { name: filled(C.palette.add, { type: W.nodeType[type] }), exact: true })
      .dragTo(canvas, { targetPosition: { x: box.width / 2 + dx, y: box.height / 2 + dy } });
    const settings = await settingsOf(page, type, "");
    await settings.getByLabel(S.name, { exact: true }).fill(called);
    await expect(stepOf(page, type, called)).toBeVisible();
    return settings;
  };

  await test.step("the trigger: its form, and the working days between two dates", async () => {
    const settings = await open(page, "trigger", W.nodeType.trigger, "");
    await settings.getByLabel(S.name, { exact: true }).fill("Leave asked");
    await pick(settings, S.trigger.form, leave.name);
    await settings.getByRole("button", { name: S.fields.addWorkingDays, exact: true }).click();
    await expect(settings.getByLabel(S.fields.name, { exact: true })).toHaveValue("working_days");
    await expect(settings.getByLabel(S.fields.from, { exact: true })).toHaveValue("start_date");
    await expect(settings.getByLabel(S.fields.to, { exact: true })).toHaveValue("end_date");
  });

  await test.step("the manager's approval", async () => {
    const settings = await drop("approval", "Manager", -380, -200);
    const person = await addPerson(settings, S.approval.approvers);
    // a manager is what a new person starts as
    await expect(person.getByLabel(S.people.who, { exact: true })).toHaveValue("manager");
  });

  await test.step("the condition: over 3 days", async () => {
    const settings = await drop("condition", "How long", -380, 0);
    await settings.getByRole("button", { name: S.branches.add, exact: true }).click();
    await settings.getByLabel(S.branches.label, { exact: true }).fill("More than 3 days");
    await settings.getByRole("button", { name: L.addCondition, exact: true }).click();
    // it starts on what the trigger works out
    await expect(settings.getByLabel(L.source, { exact: true }).locator("option:checked"))
      .toHaveText(filled(S.source.field, { name: "working_days" }));
    await settings.getByLabel(L.operator, { exact: true }).selectOption({ label: L.op.gt });
    await settings.getByLabel(L.value, { exact: true }).fill("3");
  });

  await test.step("HR's approval, by role", async () => {
    const settings = await drop("approval", "HR decides", -380, 220);
    const person = await addPerson(settings, S.approval.approvers);
    await person.getByLabel(S.people.who, { exact: true }).selectOption({ label: S.people.kind.role });
    await pick(person, S.people.role, hr);
  });

  await test.step("the review status, the notification and the ends", async () => {
    const action = await drop("action", "Mark it", 380, -200);
    await action.getByRole("radio", { name: S.action.statuses.approved, exact: true }).check();

    const notify = await drop("notify", "Tell them", 380, 0);
    const person = await addPerson(notify, S.notify.recipients);
    await person.getByLabel(S.people.who, { exact: true }).selectOption({ label: S.people.kind.requester });
    await notify.getByLabel(S.message.title, { exact: true }).fill("Enjoy your leave");
    await notify.getByLabel(S.message.body, { exact: true }).fill("It is approved.");

    const granted = await drop("end", "Granted", 380, 220);
    await granted.getByRole("radio", { name: new RegExp(`^${S.end.outcomes.approved}`) }).check();
    // the one that was there, now the only end without a name
    const refusedEnd = await open(page, "end", W.nodeType.end, "");
    await refusedEnd.getByLabel(S.name, { exact: true }).fill("Refused");
    await refusedEnd.getByRole("radio", { name: new RegExp(`^${S.end.outcomes.rejected}`) }).check();
  });

  await test.step("the lines", async () => {
    const kinds = {
      "Leave asked": "trigger", Manager: "approval", "How long": "condition", "HR decides": "approval", "Mark it": "action",
      "Tell them": "notify", Granted: "end", Refused: "end",
    } as const;
    type Step = keyof typeof kinds;
    const links: [Step, string | null, Step][] = [
      ["Leave asked", null, "Manager"],
      ["Manager", C.port.approved, "How long"],
      ["Manager", C.port.rejected, "Refused"],
      ["How long", "More than 3 days", "HR decides"],
      ["How long", C.port.otherwise, "Mark it"],
      ["HR decides", C.port.approved, "Mark it"],
      ["HR decides", C.port.rejected, "Refused"],
      ["Mark it", null, "Tell them"],
      ["Tell them", null, "Granted"],
    ];
    for (const [from, port, to] of links) {
      await draw(page, stepOf(page, kinds[from], from), port, stepOf(page, kinds[to], to));
      await expect(lineOf(page, from, port, to), `${from} > ${port ?? "next"} > ${to}`).toHaveCount(1);
    }
  });

  await publishButton(page).click();
  await expect(page.getByText(C.publish.done)).toBeVisible();
  await expect(page.getByText(W.status.live, { exact: true })).toBeVisible();
  await expect(page.getByText(filled(C.header.version, { number: 1 }), { exact: true })).toBeVisible();

  const saved = await world.read(id);
  expect(saved).toMatchObject({ name, status: "live", version: 1, has_unpublished_changes: false });
  const steps = Object.fromEntries((saved.document.nodes as { name: string; type: string; config: Record<string, unknown> }[]).map((n) => {
    // a branch's id is made up
    const branches = n.config.branches as { label: string; when: unknown }[] | undefined;
    return [n.name, { type: n.type, config: branches ? { branches: branches.map(({ label, when }) => ({ label, when })) } : n.config }];
  }));
  const approval = { mode: "any", on_reject: "route", comment_required_on_reject: false, deadline: null, channels: ["in_app", "email"] };
  expect(steps).toEqual({
    "Leave asked": {
      type: "trigger",
      config: {
        events: ["submission.submitted"], form_id: leave.id, filter: null,
        fields: { working_days: { working_days_between: [{ var: "q.start_date" }, { var: "q.end_date" }] } },
      },
    },
    Manager: { type: "approval", config: { ...approval, approvers: [{ kind: "manager", of: "requester", levels: 1 }] } },
    "How long": {
      type: "condition",
      config: { branches: [{ label: "More than 3 days", when: { and: [{ and: [{ ">": [{ var: "fields.working_days" }, 3] }] }] } }] },
    },
    "HR decides": {
      type: "approval",
      config: { ...approval, approvers: [{ kind: "role", of: "requester", role_id: hrId, unit_id: null }] },
    },
    "Mark it": { type: "action", config: { run: { action: "submission.set_review_status", status: "approved" } } },
    "Tell them": {
      type: "notify",
      config: {
        recipients: [{ kind: "requester" }], template: "system.message",
        params: { title: "Enjoy your leave", body: "It is approved." }, channels: ["in_app"],
      },
    },
    Granted: { type: "end", config: { outcome: "approved", channels: ["in_app", "email"] } },
    Refused: { type: "end", config: { outcome: "rejected", channels: ["in_app", "email"] } },
  });
  expect(linesOf(saved.document)).toEqual([
    "HR decides > approved > Mark it",
    "HR decides > rejected > Refused",
    "How long > More than 3 days > HR decides",
    "How long > default > Mark it",
    "Leave asked > next > Manager",
    "Manager > approved > How long",
    "Manager > rejected > Refused",
    "Mark it > next > Tell them",
    "Tell them > next > Granted",
  ]);
  // what runs is what was drawn
  const version = await ok(await world.admin.api.get(`/workflows/${id}/versions/1`));
  expect(version.document).toEqual(saved.document);
  expect(quiet).toEqual([]);
});

test("steps can be connected with the keyboard alone", async () => {
  const made = await world.workflow(`Keyboard ${world.run}`, documentOf([
    node("t", "trigger", "Request", { form_id: plain.id }),
    node("a", "action", "Mark", { run: { action: "submission.set_review_status", status: "in_review" } }),
    node("end", "end", "Finish"),
  ], []));
  const page = await openEditor(made.id);
  /** Presses Tab until it is there, as a person without a mouse does. */
  const tabTo = async (to: Locator, what: string) => {
    for (let i = 0; i < 80; i++) {
      if (await to.evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press("Tab");
    }
    throw new Error(`80 times Tab didn't lead to ${what}`);
  };
  const goesNext = panelOf(page).getByRole("region", { name: C.connections.title }).getByLabel(C.connections.next, { exact: true });

  await expect(stepOf(page, "trigger", "Request")).toBeVisible();
  await tabTo(stepOf(page, "trigger", "Request"), "the trigger");
  await page.keyboard.press("Enter");
  await expect(goesNext).toBeVisible();
  await tabTo(goesNext, "where the trigger goes next");
  await page.keyboard.press("M"); // the option that starts with it
  await expect(goesNext.locator("option:checked")).toHaveText("Mark");
  await expect(lineOf(page, "Request", null, "Mark")).toHaveCount(1);

  // the panel comes after the canvas, so back to the next step
  await page.keyboard.press("Shift+Tab");
  for (let i = 0; i < 80 && !(await stepOf(page, "action", "Mark").evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Shift+Tab");
  }
  await page.keyboard.press("Enter");
  await settingsOf(page, "action", "Mark");
  await tabTo(goesNext, "where the action goes next");
  await page.keyboard.press("F");
  await expect(goesNext.locator("option:checked")).toHaveText("Finish");

  await expect.poll(async () => linesOf((await world.read(made.id)).document)).toEqual([
    "Mark > next > Finish", "Request > next > Mark",
  ]);
  expect((await ok(await world.admin.api.post(`/workflows/${made.id}/check`))).issues).toEqual([]);
});

test("undo and redo, saving by itself, and the same after a reload", async () => {
  const made = await world.workflow(`Undo ${world.run}`, smallDocument());
  const page = await openEditor(made.id);
  const quiet = complaints(page);
  const undo = page.getByRole("button", { name: C.header.undo, exact: true });
  const redo = page.getByRole("button", { name: C.header.redo, exact: true });
  const finish = stepOf(page, "end", "Finish");
  const position = async () => stepNamed((await world.read(made.id)).document, "Finish").position;
  const before = await position();
  await expectSaved(page);
  await expect(undo).toBeDisabled();

  // a drag of many moves is one step, saved without being asked
  await dragBy(page, finish, 160, 60);
  await expect.poll(position).not.toEqual(before);
  await expectSaved(page);
  const after = await position();
  expect(after.x).toBeGreaterThan(before.x + 100);
  expect(after.y).toBeGreaterThan(before.y + 30);
  await undo.click();
  await expect(undo, "the whole drag was one step").toBeDisabled();
  await expect.poll(position).toEqual(before);
  await redo.click();
  await expect(redo).toBeDisabled();
  await expect.poll(position).toEqual(after);

  // the same with the keys, and for a setting
  const settings = await open(page, "end", "Finish");
  await settings.getByLabel(S.name, { exact: true }).fill("All done");
  await expect(stepOf(page, "end", "All done")).toBeVisible();
  await stepOf(page, "end", "All done").click(); // a text box keeps its own undo
  await page.keyboard.press("Control+z");
  await expect(finish).toBeVisible();
  await page.keyboard.press("Control+y");
  await expect(stepOf(page, "end", "All done")).toBeVisible();
  await expect.poll(async () => stepNamed((await world.read(made.id)).document, "All done")?.position).toEqual(after);
  await expectSaved(page);

  const saved = await world.read(made.id);
  await page.reload();
  await expect(stepOf(page, "end", "All done")).toBeVisible();
  await expect(lineOf(page, "Request", null, "All done")).toHaveCount(1);
  await expect(nameField(page)).toHaveValue(made.name);
  await expectSaved(page);
  await expect(undo).toBeDisabled();
  // opening it changed nothing
  expect((await world.read(made.id)).draft_etag).toBe(saved.draft_etag);
  expect(quiet).toEqual([]);
});

test("Delete and Backspace only delete a step on the canvas itself", async () => {
  const made = await world.workflow(`Keys ${world.run}`, documentOf([
    node("t", "trigger", "Request", { form_id: plain.id }),
    node("ask", "approval", "Ask HR", { approvers: [{ kind: "role", role_id: null, unit_id: null }] }),
    node("end", "end", "Finish"),
  ], [["t", "next", "ask"], ["ask", "approved", "end"], ["ask", "rejected", "end"]]));
  const page = await openEditor(made.id);
  const ask = stepOf(page, "approval", "Ask HR");
  const settings = await open(page, "approval", "Ask HR");

  for (const [label, option] of [[S.people.role, hr], [S.people.unit, "A HQ"]]) {
    const picker = settings.getByLabel(label, { exact: true });
    // left with Escape
    await picker.click();
    await expect(settings.getByRole("searchbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings.getByRole("searchbox")).toHaveCount(0);
    await expect(picker, `${label}, after Escape`).toBeFocused();
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await expect(ask).toHaveCount(1);
    // and after a choice
    await pick(settings, label, option);
    await expect(picker, `${label}, after a choice`).toBeFocused();
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await expect(ask).toHaveCount(1);
  }

  // in a text box it deletes a letter
  const name = settings.getByLabel(S.name, { exact: true });
  await name.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Delete");
  await expect(name).toHaveValue("sk HR");
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await expect(name).toHaveValue("sk H");
  await expect.poll(async () => stepNamed((await world.read(made.id)).document, "sk H")?.config.approvers)
    .toEqual([{ kind: "role", of: "requester", role_id: hrId, unit_id: world.fx.A.unit_id }]);

  await stepOf(page, "approval", "sk H").click();
  await page.keyboard.press("Delete");
  await expect(stepOf(page, "approval", "sk H")).toHaveCount(0);
  await expect.poll(async () => (await world.read(made.id)).document.nodes.map((n: { name: string }) => n.name)).toEqual(["Request", "Finish"]);
  // with the lines that touched it
  expect((await world.read(made.id)).document.edges).toEqual([]);
});

test("lines stay on their branches as those are added, moved and removed", async () => {
  const made = await world.workflow(`Branches ${world.run}`, documentOf([
    node("t", "trigger", "Request", { form_id: plain.id }),
    node("which", "condition", "Which", { branches: [{ id: "b_long", label: "Long" }, { id: "b_short", label: "Short" }] }),
    node("ask", "approval", "Ask", { approvers: [{ kind: "manager" }] }, { x: -450, y: 480 }),
    node("low", "end", "Low", {}, { x: -100, y: 480 }),
    node("other", "end", "Other", {}, { x: 250, y: 480 }),
    node("yes", "end", "Yes", {}, { x: -550, y: 760 }),
    node("no", "end", "No", {}, { x: -250, y: 760 }),
  ], [
    ["t", "next", "which"], ["which", "b_long", "ask"], ["which", "b_short", "low"], ["which", "default", "other"],
    ["ask", "approved", "yes"], ["ask", "rejected", "no"],
  ]));
  const page = await openEditor(made.id);
  const which = stepOf(page, "condition", "Which");
  /** Each line leaves the step right under its own port. */
  const expectOnPorts = async (ports: [string, string][]) => {
    for (const [port, to] of ports) {
      await expect.poll(async () => {
        const dot = (await wayOut(which, port).boundingBox())!;
        const start = await lineOf(page, "Which", port, to).locator("path").first().evaluate((el) => {
          // from the drawing's own measure to the screen's: it is zoomed and moved
          const drawing = el.closest<HTMLElement>(".react-flow__viewport")!;
          const { a: zoom, e: moved } = new DOMMatrix(getComputedStyle(drawing).transform);
          const x = (el as unknown as SVGPathElement).getPointAtLength(0).x;
          return drawing.closest(".react-flow")!.getBoundingClientRect().x + x * zoom + moved;
        });
        return Math.abs(start - (dot.x + dot.width / 2));
      }, `the line from "${port}" starts at its port`).toBeLessThan(4);
    }
  };
  const branches = async () => stepNamed((await world.read(made.id)).document, "Which").config.branches.map((b: { label: string }) => b.label);
  const lines = async () => linesOf((await world.read(made.id)).document).filter((l) => l.startsWith("Which"));

  const settings = await open(page, "condition", "Which");
  await settings.getByRole("button", { name: S.branches.add, exact: true }).click();
  await settings.getByLabel(S.branches.label, { exact: true }).nth(2).fill("Middle");
  await draw(page, which, "Middle", stepOf(page, "end", "Low"));
  await expect(lineOf(page, "Which", "Middle", "Low")).toHaveCount(1);
  await expectOnPorts([["Long", "Ask"], ["Short", "Low"], ["Middle", "Low"], [C.port.otherwise, "Other"]]);

  await settings.getByRole("button", { name: filled(S.branches.moveUp, { number: 3 }), exact: true }).click();
  await expectOnPorts([["Long", "Ask"], ["Middle", "Low"], ["Short", "Low"], [C.port.otherwise, "Other"]]);
  await expect.poll(branches).toEqual(["Long", "Middle", "Short"]);
  expect(await lines()).toEqual(["Which > Long > Ask", "Which > Middle > Low", "Which > Short > Low", "Which > default > Other"]);

  await settings.getByRole("button", { name: filled(S.branches.remove, { number: 2 }), exact: true }).click();
  await expect(lineOf(page, "Which", "Middle", "Low")).toHaveCount(0);
  await expectOnPorts([["Long", "Ask"], ["Short", "Low"], [C.port.otherwise, "Other"]]);
  await expect.poll(branches).toEqual(["Long", "Short"]);
  expect(await lines()).toEqual(["Which > Long > Ask", "Which > Short > Low", "Which > default > Other"]);

  // returned to its sender, a rejection has no way out of its own
  const approval = await open(page, "approval", "Ask");
  await approval.getByRole("radio", { name: new RegExp(`^${S.approval.rejects.return}`) }).check();
  await expect(lineOf(page, "Ask", C.port.rejected, "No")).toHaveCount(0);
  await expect(lineOf(page, "Ask", C.port.approved, "Yes")).toHaveCount(1);
  await expect.poll(async () => linesOf((await world.read(made.id)).document)).toEqual([
    "Ask > approved > Yes", "Request > next > Which", "Which > Long > Ask", "Which > Short > Low", "Which > default > Other",
  ]);
});

test("what an unfinished workflow needs is listed, and each entry leads to its setting", async () => {
  const made = await world.workflow(`Unfinished ${world.run}`, documentOf([
    node("t", "trigger", "Request"), node("ask", "approval", "Ask"), node("end", "end", "Finish"),
  ], [["t", "next", "ask"], ["ask", "approved", "end"]]));
  const page = await openEditor(made.id);
  await expectSaved(page);
  await publishButton(page).click();
  await expect(page.getByText(C.publish.refused)).toBeVisible();
  const list = page.getByRole("region", { name: C.issues.title, exact: true });
  const entry = (text: string) => list.getByRole("button").filter({ hasText: text });
  await expect(list.getByRole("button", { name: /^Request: / })).toHaveCount(1);
  expect((await world.read(made.id)).status).toBe("draft");

  // the messages are the API's own
  await entry("Choose a form for this step").click();
  const trigger = await settingsOf(page, "trigger", "Request");
  await expect(trigger.getByLabel(S.trigger.form, { exact: true })).toBeFocused();
  await pick(trigger, S.trigger.form, plain.name);

  await entry("Choose who approves").click();
  const approval = await settingsOf(page, "approval", "Ask");
  const add = approval.getByRole("group", { name: S.approval.approvers, exact: true }).getByRole("button", { name: S.people.add });
  await expect(add).toBeFocused();
  await add.click();

  await entry("rejected").click();
  await settingsOf(page, "approval", "Ask");
  await panelOf(page).getByRole("region", { name: C.connections.title }).getByLabel(C.port.rejected, { exact: true })
    .selectOption({ label: "Finish" });

  // it is checked again as it is saved
  await expect(list.getByText(C.issues.none)).toBeVisible();
  await publishButton(page).click();
  await expect(page.getByText(C.publish.done)).toBeVisible();
  await expect(list).toHaveCount(0);
  expect((await world.read(made.id)).status).toBe("live");
});

test("a lost answer to a save: undoing and publishing gives what the page shows", async () => {
  const made = await world.workflow(`Lost ${world.run}`, smallDocument());
  const page = await openEditor(made.id);
  const saves = await loseAnswers(page, `/workflows/${made.id}`, "PATCH", 1);
  const settings = await open(page, "end", "Finish");
  await settings.getByLabel(S.name, { exact: true }).fill("A mistake");
  await expect(page.getByRole("alert").filter({ hasText: COMMON.networkError })).toBeVisible();
  // the API has it, though the page was never told
  expect(stepNamed((await world.read(made.id)).document, "A mistake")).toBeTruthy();

  await page.getByRole("button", { name: C.header.undo, exact: true }).click();
  await expect(stepOf(page, "end", "Finish")).toBeVisible();
  await publishButton(page).click();
  await expect(page.getByText(C.publish.done)).toBeVisible();
  await expect(page.getByText(C.conflict.title)).toHaveCount(0);
  await expectSaved(page);
  await expect(stepOf(page, "end", "Finish")).toBeVisible();
  expect(saves.lost).toBe(1);

  const saved = await world.read(made.id);
  expect(saved).toMatchObject({ status: "live", version: 1, has_unpublished_changes: false });
  expect(stepNamed(saved.document, "Finish")).toBeTruthy();
  const version = await ok(await world.admin.api.get(`/workflows/${made.id}/versions/1`));
  expect(version.document).toEqual(saved.document);
});

test("two lost answers in a row, and a name that ends in a space, are no conflict", async () => {
  const made = await world.workflow(`Lost twice ${world.run}`, smallDocument());
  const page = await openEditor(made.id);
  const saves = await loseAnswers(page, `/workflows/${made.id}`, "PATCH", 2);
  // the API keeps names without the spaces around them
  await nameField(page).fill(`Renamed once ${world.run} `);
  await expect(page.getByRole("alert").filter({ hasText: COMMON.networkError })).toBeVisible();
  await nameField(page).fill(`Renamed twice ${world.run} `);
  await expect.poll(() => saves.lost).toBe(2);
  await expect(page.getByText(C.save.notSaved, { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: C.header.description, exact: true }).fill("And described");
  await expectSaved(page);
  await expect(page.getByText(C.conflict.title)).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: COMMON.networkError })).toHaveCount(0);
  expect(await world.read(made.id)).toMatchObject({ name: `Renamed twice ${world.run}`, description: "And described" });
});

test("two tabs: the second one says so, keeps the first one's work and loads it", async () => {
  const made = await world.workflow(`Tabs ${world.run}`, smallDocument());
  const first = await openEditor(made.id);
  const second = await first.context().newPage();
  await second.goto(`/workflow/${made.id}`);
  await expect(stepOf(second, "end", "Finish")).toBeVisible();

  await first.bringToFront();
  await (await open(first, "end", "Finish")).getByLabel(S.name, { exact: true }).fill("From the first tab");
  await expectSaved(first);
  await expect.poll(async () => stepNamed((await world.read(made.id)).document, "From the first tab")).toBeTruthy();

  await second.bringToFront();
  await (await open(second, "end", "Finish")).getByLabel(S.name, { exact: true }).fill("From the second tab");
  const conflict = second.getByRole("alert").filter({ hasText: C.conflict.title });
  await expect(conflict).toBeVisible();
  await expect(second.getByText(C.save.stopped, { exact: true })).toBeVisible();
  await expect(publishButton(second)).toBeDisabled();
  expect(stepNamed((await world.read(made.id)).document, "From the first tab"), "nothing was overwritten").toBeTruthy();

  await conflict.getByRole("button", { name: C.conflict.load, exact: true }).click();
  await answerTo(second, C.conflict.loseTitle, C.conflict.load).click();
  await expect(stepOf(second, "end", "From the first tab")).toBeVisible();
  await expect(conflict).toHaveCount(0);
  // and goes on from there
  await (await open(second, "end", "From the first tab")).getByLabel(S.name, { exact: true }).fill("From both");
  await expect.poll(async () => stepNamed((await world.read(made.id)).document, "From both")).toBeTruthy();
  await expectSaved(second);
});

test("an edit made just before leaving is saved: Back, a notification, a link of the sidebar", async () => {
  const name = `Leaving ${world.run}`;
  const made = await world.workflow(name, smallDocument());
  const title = `Something to look at ${world.run}`;
  await world.tellAdmin(title, "/tasks");
  const savedName = async () => (await world.read(made.id)).name;
  const page = await world.page(world.admin, "/workflow");

  // the browser's own Back
  await page.getByRole("searchbox", { name: W.list.search }).fill(name);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(stepOf(page, "end", "Finish")).toBeVisible();
  await nameField(page).fill(`${name} by Back`);
  await page.goBack();
  await expect(page.getByRole("heading", { name: W.list.title, exact: true })).toBeVisible();
  await expect.poll(savedName).toBe(`${name} by Back`);

  // a click on a message in the bell
  await page.goto(`/workflow/${made.id}`);
  await expect(stepOf(page, "end", "Finish")).toBeVisible();
  await nameField(page).fill(`${name} by the bell`);
  await page.getByTestId("notification-bell").click();
  await page.getByRole("dialog", { name: enNotifications.title }).getByRole("button").filter({ hasText: title }).click();
  await page.waitForURL("**/tasks");
  await expect.poll(savedName).toBe(`${name} by the bell`);

  // a link asks first, and staying keeps the edit
  await page.goto(`/workflow/${made.id}`);
  await expect(stepOf(page, "end", "Finish")).toBeVisible();
  const tasks = page.getByRole("link", { name: enNavigation.tasks, exact: true });
  await nameField(page).fill(`${name} by a link`);
  await tasks.click();
  await answerTo(page, C.leave.title, C.leave.stay).click();
  expect(new URL(page.url()).pathname).toBe(`/workflow/${made.id}`);
  await expect(nameField(page)).toHaveValue(`${name} by a link`);
  await expectSaved(page);
  expect(await savedName()).toBe(`${name} by a link`);
  // with everything saved it just goes
  await tasks.click();
  await page.waitForURL("**/tasks");
});

test("someone who may only read can look and not change", async () => {
  const made = await world.workflow(`Look only ${world.run}`, smallDocument());
  const page = await openEditor(made.id, reader);
  await expect(page.getByText(C.header.readOnly)).toBeVisible();
  await expect(nameField(page)).toHaveValue(made.name);
  await expect(nameField(page)).not.toBeEditable();
  await expect(page.getByRole("complementary", { name: C.palette.title })).toHaveCount(0);
  for (const name of [C.header.publish, C.header.undo, C.panel.deleteStep]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  const settings = await open(page, "end", "Finish");
  await expect(settings.getByLabel(S.name, { exact: true })).toBeDisabled();
  await expect(settings.getByRole("radio").first()).toBeDisabled();
  await page.keyboard.press("Delete");
  await dragBy(page, stepOf(page, "end", "Finish"), 120, 40);
  await expect(stepOf(page, "end", "Finish")).toBeVisible();

  await page.goto("/workflow");
  await expect(page.getByRole("heading", { name: W.list.title, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: W.list.new })).toHaveCount(0);
  // the API is what decides
  await refused(await reader.api.patch(`/workflows/${made.id}`, { data: { name: "Mine now" }, headers: { "If-Match": made.draft_etag } }), 403);
  await refused(await reader.api.post(`/workflows/${made.id}/publish`, { headers: { "If-Match": made.draft_etag } }), 403);
  expect((await world.read(made.id)).draft_etag).toBe(made.draft_etag);
});

test("without the permission, or from another organisation, there is nothing to see", async () => {
  const made = await world.workflow(`Secret plan ${world.run}`, smallDocument("Hidden end"));
  for (const url of ["/workflow", `/workflow/${made.id}`]) {
    const asked: string[] = [];
    const page = await world.page(nobody, url, {}, (p) => {
      p.on("request", (r) => { if (r.url().startsWith(`${API_URL}/workflows`)) asked.push(r.url()); });
    });
    await expect(page.getByRole("heading", { name: COMMON.accessDeniedTitle })).toBeVisible();
    await expect(page.getByRole("link", { name: enNavigation.workflow, exact: true })).toHaveCount(0);
    expect(asked).toEqual([]);
  }

  // B's admin holds every permission, in B
  let answers = async () => "";
  const page = await world.page(world.stranger, `/workflow/${made.id}`, {}, (p) => { answers = answersTo(p); });
  await expect(page.getByRole("heading", { name: C.gone.notFoundTitle })).toBeVisible();
  await expect(canvasOf(page)).toHaveCount(0);
  await page.goto("/workflow");
  await expect(page.getByText(W.list.empty)).toBeVisible();
  for (const where of [await page.content(), await answers()]) {
    expect(where).not.toContain("Secret plan");
    expect(where).not.toContain("Hidden end");
  }
});

test("the list: search, status, what each version changed, and retire", async () => {
  const [draft, live] = [`Alpha ${world.run}`, `Beta ${world.run}`];
  await world.workflow(draft, smallDocument());
  let beta = await world.workflow(live, smallDocument(), true);
  // its second version tells somebody before it ends
  beta = await world.publish(await ok(await world.admin.api.patch(`/workflows/${beta.id}`, {
    headers: { "If-Match": beta.draft_etag },
    data: {
      document: documentOf([
        node("t", "trigger", "Request", { form_id: plain.id }),
        node("tell", "notify", "Tell the sender", {
          recipients: [{ kind: "requester" }], template: "system.message", params: { title: "Hello", body: "There" },
        }),
        node("end", "end", "Finish"),
      ], [["t", "next", "tell"], ["tell", "next", "end"]]),
    },
  })));
  expect(beta.version).toBe(2);

  const page = await world.page(world.admin, "/workflow");
  const row = (name: string) => page.getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
  const search = page.getByRole("searchbox", { name: W.list.search });
  const status = page.getByLabel(W.list.filterStatus);
  await search.fill(draft);
  await expect(row(draft)).toHaveCount(1);
  await expect(row(live)).toHaveCount(0);
  await expect(row(draft)).toContainText(W.list.noVersion);
  await status.selectOption({ label: W.status.live });
  await expect(page.getByText(W.list.emptyFiltered)).toBeVisible();
  await search.fill(String(world.run));
  await expect(row(live)).toHaveCount(1);
  await expect(row(draft)).toHaveCount(0);
  await expect(row(live)).toContainText(filled(W.list.versionNumber, { number: 2 }));

  await page.getByRole("button", { name: filled(W.list.history, { name: live }), exact: true }).click();
  const history = page.getByRole("dialog", { name: filled(W.list.historyTitle, { name: live }) });
  const second = history.getByRole("listitem").filter({ hasText: filled(W.versions.version, { number: 2 }) }).first();
  await expect(second.getByText(W.versions.current, { exact: true })).toBeVisible();
  await second.getByRole("button", { name: W.versions.whatChanged }).click();
  const change = (kind: string, text: string) => second.getByRole("listitem").filter({ hasText: kind }).filter({ hasText: text });
  await expect(change(W.diff.added, "Tell the sender").first()).toBeVisible();
  await expect(change(W.diff.added, filled(W.diff.lineNoPort, { from: "Request", to: "Tell the sender" }))).toHaveCount(1);
  await expect(change(W.diff.removed, filled(W.diff.lineNoPort, { from: "Request", to: "Finish" }))).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);

  await page.getByRole("button", { name: filled(W.list.retire, { name: live }), exact: true }).click();
  await answerTo(page, W.list.retireTitle, COMMON.cancel).click();
  expect((await world.read(beta.id)).status).toBe("live");
  await page.getByRole("button", { name: filled(W.list.retire, { name: live }), exact: true }).click();
  await answerTo(page, W.list.retireTitle, W.list.retireConfirm).click();
  await expect(page.getByText(W.list.retired)).toBeVisible();
  await expect(row(live), "it is no longer among the live ones").toHaveCount(0);
  await status.selectOption({ label: W.status.retired });
  await expect(row(live)).toContainText(W.status.retired);
  await expect(page.getByRole("button", { name: filled(W.list.retire, { name: live }), exact: true })).toHaveCount(0);
  expect((await world.read(beta.id)).status).toBe("retired");
});
