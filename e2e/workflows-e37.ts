import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import {
  expect as baseExpect, request, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page,
} from "@playwright/test";

import arBuilder from "../messages/ar/builder.json";
import arCommon from "../messages/ar/common.json";
import arTasks from "../messages/ar/tasks.json";
import arCanvas from "../messages/ar/workflowCanvas.json";
import arSettings from "../messages/ar/workflowSettings.json";
import arWorkflows from "../messages/ar/workflows.json";
import enBuilder from "../messages/en/builder.json";
import enCommon from "../messages/en/common.json";
import enTasks from "../messages/en/tasks.json";
import enCanvas from "../messages/en/workflowCanvas.json";
import enSettings from "../messages/en/workflowSettings.json";
import enWorkflows from "../messages/en/workflows.json";
import type { NodeType } from "../dto/workflow/document";
import { APP, made, ok, speak, type Lang, type MadeForm } from "./forms-e29";
import { createIsolationFixture, removeIsolationFixture, type IsoFixture } from "./isolation-fixture";
import { API_URL, PASSWORD } from "./users";

// E3.7: what the workflow builder's and the task inbox's specs share. The
// throwaway organisations with their people, forms and workflows, the engine,
// and the hands on the canvas.

/* eslint-disable @typescript-eslint/no-explicit-any */

// a remote database, two workers and a slow disk
export const expect = baseExpect.configure({ timeout: 15_000 });

/** The texts of the new screens, as the messages have them. */
export const TEXT = {
  en: { canvas: enCanvas, settings: enSettings, workflows: enWorkflows, tasks: enTasks, common: enCommon, logic: enBuilder.logic },
  ar: { canvas: arCanvas, settings: arSettings, workflows: arWorkflows, tasks: arTasks, common: arCommon, logic: arBuilder.logic },
};

/** A message with its values put in (no plurals). */
export const filled = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));

const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const startsWith = (text: string) => new RegExp(`^${literally(text)}`);

// for calls that may be repeated: the API closes a connection it hasn't heard
// from in a while, sometimes just as the next call goes out on it
export const AGAIN = { maxRetries: 2 };

// ── python, for what the API has no endpoint for ────────────────────────────

const API_DIR = path.resolve(__dirname, "../../cx-api");
const PYTHON = process.env.E2E_API_PYTHON
  ?? path.join(API_DIR, process.platform === "win32" ? "venv/Scripts/python.exe" : "venv/bin/python");

export async function python(code: string, ...args: (string | number)[]): Promise<string> {
  const { stdout } = await promisify(execFile)(PYTHON, ["-c", code, ...args.map(String)], {
    cwd: API_DIR, encoding: "utf8", timeout: 180_000, env: { ...process.env, PYTHONUTF8: "1" },
  });
  return stdout.trim().split(/\r?\n/).pop() ?? "";
}

// Workflows have no delete endpoint and keep their organisation from being
// deleted. Only those of this tag's two organisations: by their names.
const REMOVE_WORKFLOWS = `
import sys
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names
delete = text(
    "DELETE FROM workflows WHERE organisation_id IN (SELECT id FROM organisations WHERE name IN :names)"
).bindparams(bindparam("names", expanding=True))
with system_session() as db:
    db.execute(delete, {"names": list(_e2e_isolation_names(sys.argv[1]).values())})
    db.commit()
`;

// The relay and the engine as the scheduler's tick runs them, at once and for
// this organisation alone. Not /internal/jobs/tick itself, as the curl suites
// use: they start an API with a Redis prefix of its own, while the one
// Playwright starts shares its "ran a moment ago" marks with the deployed API,
// and a tick there would also run every other job over everybody's data.
const ENGINE = `
import sys, time
from datetime import datetime, timezone
import models
from sqlalchemy import text
from db import system_session
from modules.events import repository as events, service as relay
from modules.workflows import engine
ORG = int(sys.argv[1])

def ids(db, sql):
    return list(db.execute(text(sql), {"org": ORG, "now": datetime.now(timezone.utc)}).scalars())

events.pending_event_ids = lambda db, *, now, limit: ids(
    db, "SELECT id FROM event_outbox WHERE organisation_id = :org AND status = 'pending' AND available_at <= :now ORDER BY id")
left = None
for _ in range(20):
    with system_session() as db:
        # taken by an API of an older version, which started no workflow for it
        db.execute(text(
            "UPDATE event_outbox e SET status = 'pending', processed_at = NULL, attempts = 0, available_at = now() "
            "WHERE organisation_id = :org AND event_type = 'submission.submitted' AND status = 'done' AND NOT EXISTS "
            "(SELECT 1 FROM processed_events p WHERE p.event_id = e.id AND p.handler = 'workflows.start')"), {"org": ORG})
        db.commit()
        relay.relay(db)
    with system_session() as db:
        due = ids(db, "SELECT id FROM workflow_instances WHERE organisation_id = :org AND status = 'running' AND available_at <= :now")
    engine.run([(i, ORG) for i in due])
    with system_session() as db:
        left = len(ids(db, "SELECT id FROM event_outbox WHERE organisation_id = :org AND status = 'pending' AND available_at <= now() + interval '10 minutes'"))
        left += len(ids(db, "SELECT id FROM workflow_instances WHERE organisation_id = :org AND status = 'running'"))
    if left == 0:
        break
    time.sleep(2)  # the deployed API's own tick has one of them just now
print(left)
`;

const TELL = `
import sys
import models
from common.db_scope import organisation_scope
from db import system_session
from modules.notifications import service
organisation, employee, title, link = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4]
with system_session() as db, organisation_scope(db, organisation):
    service.notify(db, organisation_id=organisation, recipient_ids=[employee], template="system.message",
                   params={"title": title, "body": title}, link=link, channels=["in_app"])
    db.commit()
`;

// ── the organisations ───────────────────────────────────────────────────────

export type State = Awaited<ReturnType<BrowserContext["storageState"]>>;
export interface Person { id: number; name: string; email: string; state: State; api: APIRequestContext }

/** Signs in and keeps the session as the sign-in page does: the cookies, and
 *  the user with their permissions in localStorage. */
export async function signIn(email: string): Promise<Person> {
  const first = await request.newContext({ baseURL: API_URL });
  const { user } = await ok(await first.post("/auth/employee/login", { data: { email, password: PASSWORD } }));
  const { cookies } = await first.storageState();
  await first.dispose();
  const { permissions, ...rest } = user as { permissions: string[] } & Record<string, unknown>;
  const state: State = {
    cookies,
    origins: [{
      origin: APP,
      localStorage: [
        { name: "permissions", value: JSON.stringify(Object.fromEntries(permissions.map((p) => [p, true]))) },
        { name: "user", value: JSON.stringify(rest) },
      ],
    }],
  };
  return {
    id: user.id, name: `${user.first_name} ${user.last_name}`, email, state,
    api: await request.newContext({ baseURL: API_URL, storageState: state }),
  };
}

export interface Look { lang?: Lang; size?: "wide" | "phone"; dark?: boolean }
const SIZES = { wide: { width: 1920, height: 1080 }, phone: { width: 390, height: 844 } };

/** Two throwaway organisations, A (where everything is) and B, and what a spec makes in them. */
export class World {
  readonly run = Date.now();
  private readonly people: Person[] = [];
  private contexts: BrowserContext[] = [];

  private constructor(
    private readonly browser: Browser, readonly tag: string, readonly fx: IsoFixture,
    readonly admin: Person, readonly stranger: Person,
  ) {
    this.people.push(admin, stranger);
  }

  static async open(browser: Browser, tag: string): Promise<World> {
    let fx: IsoFixture;
    try {
      fx = createIsolationFixture(tag);
    } catch {
      // left by a run that was killed: its workflows keep the organisations there
      await python(REMOVE_WORKFLOWS, tag);
      fx = createIsolationFixture(tag);
    }
    try {
      return new World(browser, tag, fx, await signIn(fx.A.email), await signIn(fx.B.email));
    } catch (e) {
      removeIsolationFixture(tag);
      throw e;
    }
  }

  /** The organisations and all that is in them. In afterAll, which runs after a failure too. */
  async remove(): Promise<void> {
    await this.closePages();
    await Promise.all(this.people.map((p) => p.api.dispose()));
    await python(REMOVE_WORKFLOWS, this.tag);
    removeIsolationFixture(this.tag);
  }

  async role(name: string, permissions: string[] = []): Promise<number> {
    const all: { id: number; resource: string; action: string }[] = await ok(await this.admin.api.get("/roles/permissions", AGAIN));
    const ids = all.filter((p) => permissions.includes(`${p.resource}:${p.action}`)).map((p) => p.id);
    expect(ids).toHaveLength(permissions.length);
    return (await ok(await this.admin.api.post("/roles", { data: { name, permission_ids: ids } }), 201)).id;
  }

  /** Someone new in A's only unit. */
  async hire(first: string, last: string, more: { manager_id?: number; role_id?: number } = {}): Promise<Person> {
    const username = `${this.tag}_${first}_${this.run}`.toLowerCase();
    const email = `${username}@example.com`;
    await ok(await this.admin.api.post("/employees", {
      data: { first_name: first, last_name: last, username, email, password: PASSWORD, unit_id: this.fx.A.unit_id, ...more },
    }), 201);
    const person = await signIn(email);
    this.people.push(person);
    return person;
  }

  /** A form for employees; a new one is published at once. */
  async form(data: object): Promise<MadeForm> {
    return made(await ok(await this.admin.api.post("/forms", {
      data: { type: "questionnaire", submitter_type: ["employee"], ...data },
    }), 201));
  }

  async workflow(name: string, document: object, publish = false): Promise<any> {
    const draft = await ok(await this.admin.api.post("/workflows", { data: { name, document } }), 201);
    return publish ? this.publish(draft) : draft;
  }

  async publish(draft: { id: number; draft_etag: string }): Promise<any> {
    return ok(await this.admin.api.post(`/workflows/${draft.id}/publish`, { headers: { "If-Match": draft.draft_etag } }));
  }

  /** The workflow as it is saved. */
  async read(id: number): Promise<any> {
    return ok(await this.admin.api.get(`/workflows/${id}`, AGAIN));
  }

  /** One finished response of this person: its id. */
  async respond(person: Person, form: MadeForm, answers: Record<string, unknown>): Promise<number> {
    const started = await ok(await person.api.post("/submissions/start", { data: { form_id: form.id } }), 201);
    await ok(await person.api.post(`/submissions/${started.id}/submit`, { data: { answers } }));
    return started.id;
  }

  /** Takes the steps that are due now, rather than within the minute. */
  async runEngine(): Promise<void> {
    expect(await python(ENGINE, this.fx.A.org_id), "steps and events the engine left").toBe("0");
  }

  /** The person's open task of this workflow. */
  async taskOf(person: Person, workflow: string): Promise<any> {
    const page = await ok(await person.api.get("/workflow-tasks?limit=200", AGAIN));
    const found = page.items.filter((t: { workflow_name: string }) => t.workflow_name === workflow);
    expect(found, `${person.name}'s open tasks of "${workflow}"`).toHaveLength(1);
    return found[0];
  }

  /** A message in A's admin's bell. */
  async tellAdmin(title: string, link: string): Promise<void> {
    await python(TELL, this.fx.A.org_id, this.admin.id, title, link);
  }

  /** A page of this person's, in a browser context of its own. `before`: what must be there before it loads. */
  async page(
    who: { state: State | string }, url: string, { lang = "en", size = "wide", dark = false }: Look = {},
    before?: (page: Page) => Promise<unknown> | void,
  ): Promise<Page> {
    const context = await this.browser.newContext({ baseURL: APP, storageState: who.state, viewport: SIZES[size] });
    this.contexts.push(context);
    context.setDefaultTimeout(15_000);
    context.setDefaultNavigationTimeout(60_000);
    if (dark) await context.addInitScript(() => localStorage.setItem("theme", "dark"));
    const page = await context.newPage();
    await speak(page, lang);
    await before?.(page);
    await page.goto(url);
    return page;
  }

  async closePages(): Promise<void> {
    await Promise.all(this.contexts.splice(0).map((c) => c.close()));
  }
}

// ── documents ───────────────────────────────────────────────────────────────

/** A step of a document made through the API; the API fills in the settings left out. */
export const node = (id: string, type: NodeType, name: string, config: object = {}, position = { x: 0, y: 0 }) =>
  ({ id, type, name, config, position });

/** The document of these steps, one under the other unless they say where. Links: [from, port, to]. */
export function documentOf(nodes: ReturnType<typeof node>[], links: [string, string, string][]): object {
  return {
    schema: "workflow/1.0",
    nodes: nodes.map((n, i) => ({ ...n, position: n.position.x || n.position.y ? n.position : { x: 0, y: i * 200 } })),
    edges: links.map(([source, port, target], i) => ({ id: `e${i}`, source, port, target })),
  };
}

/** Trigger, more than 3 days?, one approval, approved or rejected. Only the bell is told. */
export function approvalDocument(form: MadeForm, approval: object, names = {
  start: "Request", condition: "How long", branch: "Over 3 days", ask: "Approve the request", yes: "Granted", no: "Refused",
}): object {
  const channels = ["in_app"];
  const links: [string, string, string][] = [
    ["t", "next", "c"], ["c", "long", "ask"], ["c", "default", "no"], ["ask", "approved", "yes"],
  ];
  if ((approval as { on_reject?: string }).on_reject !== "return") links.push(["ask", "rejected", "no"]);
  return documentOf([
    node("t", "trigger", names.start, { form_id: form.id, fields: { days: { var: "q.days" } } }),
    node("c", "condition", names.condition, {
      branches: [{ id: "long", label: names.branch, when: { and: [{ and: [{ ">": [{ var: "fields.days" }, 3] }] }] } }],
    }),
    node("ask", "approval", names.ask, { channels, ...approval }),
    node("yes", "end", names.yes, { outcome: "approved", channels }, { x: -200, y: 620 }),
    node("no", "end", names.no, { outcome: "rejected", channels }, { x: 200, y: 620 }),
  ], links);
}

/** A saved document's lines, by the names of the steps and of the branches: "From > port > To". */
export function linesOf(document: any): string[] {
  const steps = new Map<string, any>(document.nodes.map((n: any) => [n.id, n]));
  return document.edges.map((e: any) => {
    const from = steps.get(e.source);
    const branch = from.config.branches?.find((b: any) => b.id === e.port);
    return `${from.name} > ${branch ? branch.label : e.port} > ${steps.get(e.target).name}`;
  }).sort();
}

export const stepNamed = (document: any, name: string): any => document.nodes.find((n: any) => n.name === name);

// ── the canvas ──────────────────────────────────────────────────────────────

/** The canvas itself. */
export const canvasOf = (page: Page, lang: Lang = "en") => page.getByRole("application", { name: TEXT[lang].canvas.aria.canvas });

/** A step on it, by its name (its type's name when it has none). */
export const stepOf = (page: Page, type: NodeType, name: string, lang: Lang = "en"): Locator =>
  page.getByRole("group", {
    name: startsWith(filled(TEXT[lang].canvas.aria.step, { type: TEXT[lang].workflows.nodeType[type], name })),
  });

/** A line between two steps; `port` as it is named on the canvas, null for "next". */
export const lineOf = (page: Page, from: string, port: string | null, to: string): Locator =>
  page.getByRole("group", {
    name: startsWith(port === null
      ? filled(enCanvas.aria.edge, { from, to }) : filled(enCanvas.aria.edgeFromPort, { from, port, to })),
  });

/** The settings beside the canvas. */
export const panelOf = (page: Page, lang: Lang = "en"): Locator =>
  page.getByRole("complementary", { name: TEXT[lang].canvas.panel.settings, exact: true });

// The dots of React Flow have no role or name to a person (a keyboard uses
// "Where it goes next"), so they are found by React Flow's own classes; one
// with a label has it as its title.
export const wayOut = (step: Locator, port: string | null): Locator =>
  step.locator(`.react-flow__handle.source${port === null ? "" : `[title="${port}"]`}`);
const wayIn = (step: Locator): Locator => step.locator(".react-flow__handle.target");

async function middle(of: Locator): Promise<{ x: number; y: number }> {
  await expect(of).toBeVisible();
  const box = (await of.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Draws a line with the mouse, from a way out of one step to another. */
export async function draw(page: Page, from: Locator, port: string | null, to: Locator): Promise<void> {
  const start = await middle(wayOut(from, port));
  const end = await middle(wayIn(to));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 5 });
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.mouse.up();
}

/** Drags a step with the mouse, in many small moves. */
export async function dragBy(page: Page, step: Locator, dx: number, dy: number): Promise<void> {
  const from = await middle(step);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 12 });
  await page.mouse.up();
}

/** All of what is on the page is saved. */
export const expectSaved = (page: Page): Promise<void> =>
  expect(page.getByText(enCanvas.save.saved, { exact: true })).toBeVisible();

/** Picks a form, a role or a unit in one of the panel's pickers. */
export async function pick(within: Locator, label: string, option: string): Promise<void> {
  await within.getByLabel(label, { exact: true }).click();
  await within.getByRole("searchbox", { name: enSettings.picker.search }).fill(option);
  await within.getByRole("button", { name: option, exact: true }).click();
  await expect(within.getByRole("searchbox")).toHaveCount(0);
}

/** The settings of a step that is open in the panel, once they show this name. */
export async function settingsOf(page: Page, type: NodeType, name: string): Promise<Locator> {
  const settings = panelOf(page).getByRole("region", {
    name: filled(TEXT.en.settings.label, { type: TEXT.en.workflows.nodeType[type] }), exact: true,
  });
  await expect(settings.getByLabel(enSettings.name, { exact: true })).toHaveValue(name);
  return settings;
}

/** The settings of a step, by clicking it on the canvas. "typed": its name, when it is shown by its type's. */
export async function openStep(page: Page, type: NodeType, name: string, typed = name): Promise<Locator> {
  await stepOf(page, type, name).click();
  return settingsOf(page, type, typed);
}

/** The first person of a list of people, just added. */
export async function addPerson(settings: Locator, list: string): Promise<Locator> {
  const people = settings.getByRole("group", { name: list, exact: true });
  await people.getByRole("button", { name: enSettings.people.add, exact: true }).click();
  return people.getByRole("group", { name: filled(enSettings.people.person, { number: 1 }), exact: true });
}

/** Drags a kind of step from the palette to this far from the middle of the canvas, and names it. */
export function dropper(page: Page): (type: NodeType, called: string, dx: number, dy: number) => Promise<Locator> {
  return async (type, called, dx, dy) => {
    const canvas = canvasOf(page);
    const box = (await canvas.boundingBox())!;
    await page.getByRole("button", { name: filled(enCanvas.palette.add, { type: enWorkflows.nodeType[type] }), exact: true })
      .dragTo(canvas, { targetPosition: { x: box.width / 2 + dx, y: box.height / 2 + dy } });
    const settings = await settingsOf(page, type, "");
    await settings.getByLabel(enSettings.name, { exact: true }).fill(called);
    await expect(stepOf(page, type, called)).toBeVisible();
    return settings;
  };
}

// ── dashboards ──────────────────────────────────────────────────────────────

/** A widget of a dashboard, by its title. */
export const widget = (page: Page, title: string): Locator => page.getByRole("region", { name: title, exact: true });
/** The number in a KPI widget. */
export const kpi = (page: Page, title: string): Locator => widget(page, title).locator("p.text-3xl");

// ── what goes over the wire ─────────────────────────────────────────────────

/** Lets matching requests through to the API and drops the next `times`
 *  answers that say it was done: the page can't know that it was. */
export async function loseAnswers(page: Page, url: string, method: string, times: number): Promise<{ lost: number; sent: any[] }> {
  const seen = { lost: 0, sent: [] as any[] };
  await page.route(`${API_URL}${url}`, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    seen.sent.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (seen.lost >= times || !response.ok()) return route.fulfill({ response });
    seen.lost += 1;
    await route.abort("connectionreset");
  });
  return seen;
}

/** Everything the API answers this page from now on. */
export function answersTo(page: Page): () => Promise<string> {
  const bodies: Promise<string>[] = [];
  page.on("response", (r) => {
    // a preflight has no body
    if (r.url().startsWith(API_URL)) bodies.push(r.text().then((text) => `${r.url()} ${text}`, () => ""));
  });
  return async () => (await Promise.all(bodies)).join("\n");
}

/** What the browser keeps for this page after it is closed. */
export const keptBy = (page: Page): Promise<string> =>
  page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));

/** The button of a showConfirmToast question. */
export const answerTo = (page: Page, title: string, button: string): Locator =>
  page.getByRole("alertdialog", { name: title }).getByRole("button", { name: button, exact: true });
