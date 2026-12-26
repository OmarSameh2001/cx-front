import AxeBuilder from "@axe-core/playwright";
import { test, type Page } from "@playwright/test";

import enOrganisation from "../messages/en/organisation.json";
import { complaints, refused } from "./forms-e29";
import {
  approvalDocument, canvasOf, dragBy, expect, expectSaved, filled, keptBy, panelOf, stepOf, TEXT, World, type Look, type Person,
} from "./workflows-e37";
import { API_URL, USERS } from "./users";

// E3.7: what the workflow and task screens have in common. Arabic, the dark
// theme, accessibility and what they leave in the browser; and the panel of
// the background worker. What the screens do is in e37-workflow-builder.spec.ts
// and e37-tasks.spec.ts. Undo, redo and saving by itself in the form builder,
// which shares its history with the workflow builder, are in
// e210-question-options.spec.ts ("saves the draft by itself...").
//
// All in throwaway organisations (the isolation fixture, tag e37shared). The
// platform admin only looks.

// one worker, but each test stands alone: a failure doesn't skip the others
test.describe.configure({ mode: "default" });
test.setTimeout(3 * 60_000);

const { canvas: C, settings: S, workflows: W, tasks: T } = TEXT.en;
const AR = TEXT.ar;
const HEALTH = enOrganisation.workerHealth;
const SECRET = `سر${Date.now()}`; // an answer
const STEPS = {
  start: "وصل الطلب", condition: "كم يومًا", branch: "أكثر من ثلاثة", ask: "قرار المدير", yes: "قُبل الطلب", no: "رُفض الطلب",
};

let world: World;
let boss: Person;
let workflow: number;
let task: number;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  world = await World.open(browser, "e37shared");
  boss = await world.hire("Bassem", "Boss");
  const sender = await world.hire("Salma", "Sender", { manager_id: boss.id });
  const form = await world.form({
    name: `نموذج ${world.run}`,
    fields: [
      { key: "days", question: "كم يومًا؟", type: "number", order: 0 },
      { key: "why", question: "لماذا؟", type: "long_text", order: 1 },
    ],
  });
  const name = `مسار ${world.run}`;
  workflow = (await world.workflow(name, approvalDocument(form, { approvers: [{ kind: "manager" }] }, STEPS), true)).id;
  await world.respond(sender, form, { [form.f("كم يومًا؟")]: 5, [form.f("لماذا؟")]: SECRET });
  await world.runEngine();
  task = (await world.taskOf(boss, name)).id;
});

test.afterEach(() => world?.closePages());
test.afterAll(async () => {
  test.setTimeout(3 * 60_000);
  await world?.remove();
});

/** The four new screens, each once it has what it shows. */
const SCREENS: { name: string; open: (look: Look, before?: (page: Page) => void) => Promise<Page> }[] = [
  {
    name: "the list",
    open: async (look, before) => {
      const page = await world.page(world.admin, "/workflow", look, before);
      await expect(page.getByRole("link", { name: `مسار ${world.run}`, exact: true })).toBeVisible();
      return page;
    },
  },
  {
    name: "the builder",
    open: async (look, before) => {
      const page = await world.page(world.admin, `/workflow/${workflow}`, look, before);
      await stepOf(page, "approval", STEPS.ask, look.lang).click();
      await expect(panelOf(page, look.lang).getByLabel(TEXT[look.lang ?? "en"].settings.name, { exact: true })).toHaveValue(STEPS.ask);
      return page;
    },
  },
  {
    name: "the inbox",
    open: async (look, before) => {
      const page = await world.page(boss, "/tasks", look, before);
      await expect(page.getByRole("link").filter({ hasText: STEPS.ask })).toBeVisible();
      return page;
    },
  },
  {
    name: "the task",
    open: async (look, before) => {
      const page = await world.page(boss, `/tasks/${task}`, look, before);
      await expect(page.getByText(SECRET)).toBeVisible();
      const words = TEXT[look.lang ?? "en"].tasks;
      await page.getByText(words.why.title).click();
      await page.getByText(words.history.title).click();
      await expect(page.getByText(words.history.waiting)).toBeVisible();
      return page;
    },
  },
];

// ── Arabic ──────────────────────────────────────────────────────────────────

const leaves = (value: unknown, at = ""): [string, string][] =>
  typeof value === "string" ? [[at, value]] : Object.entries(value as object).flatMap(([k, v]) => leaves(v, at ? `${at}.${k}` : k));

/** The English texts of the new screens that aren't the same in Arabic, as what they would match on a page. */
function englishTexts(): RegExp[] {
  const found: RegExp[] = [];
  for (const part of ["canvas", "settings", "workflows", "tasks"] as const) {
    const arabic = new Map(leaves(AR[part]));
    for (const [at, text] of leaves(TEXT.en[part])) {
      // plurals have words of their own around the numbers, checked nowhere here
      if (arabic.get(at) === text || /, (plural|select),/.test(text)) continue;
      const own = text.replace(/\{\w+\}/g, "");
      if (!/[A-Za-z]{3}/.test(own)) continue;
      found.push(new RegExp(`^${text.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, ".+")}$`));
    }
  }
  return found;
}

/** Every text a person or a screen reader gets from the page. */
const textsOf = (page: Page): Promise<string[]> => page.evaluate(() => {
  const texts = new Set<string>();
  const add = (text: string | null | undefined) => {
    const clean = text?.replace(/\s+/g, " ").trim();
    if (clean) texts.add(clean);
  };
  for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
    if (["SCRIPT", "STYLE", "NOSCRIPT"].includes(el.tagName)) continue;
    for (const name of ["aria-label", "aria-roledescription", "title", "placeholder"]) add(el.getAttribute(name));
    for (const child of Array.from(el.childNodes)) if (child.nodeType === Node.TEXT_NODE) add(child.textContent);
  }
  return [...texts];
});

async function expectArabic(page: Page, where: string): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const texts = await textsOf(page);
  expect(texts.length, where).toBeGreaterThan(10);
  const english = englishTexts();
  expect(texts.filter((text) => english.some((e) => e.test(text))), `${where}: English texts`).toEqual([]);
  // next-intl shows the key of a message that isn't there
  expect(texts.filter((text) => /\b(workflows|workflowCanvas|workflowSettings|tasks)\.[a-z]\w*/.test(text)), `${where}: message keys`).toEqual([]);
}

test("in Arabic every new screen reads right to left, with nothing left in English", async () => {
  expect(englishTexts().length).toBeGreaterThan(200);
  for (const screen of SCREENS) {
    const page = await screen.open({ lang: "ar" });
    await expectArabic(page, screen.name);
    if (screen.name === "the builder") {
      // the settings of each kind of step this workflow has
      for (const [type, name] of [["trigger", STEPS.start], ["condition", STEPS.condition], ["end", STEPS.yes]] as const) {
        await stepOf(page, type, name, "ar").click();
        await expect(panelOf(page, "ar").getByLabel(AR.settings.name, { exact: true })).toHaveValue(name);
        await expectArabic(page, `the settings of ${type}`);
      }
      await page.getByRole("button", { name: AR.canvas.header.versions, exact: true }).click();
      await expect(page.getByText(AR.workflows.versions.current, { exact: true })).toBeVisible();
      await expectArabic(page, "the version history");
    }
    await world.closePages();
  }
});

test("in Arabic the canvas works: a step is added, and dragged the way the mouse goes", async () => {
  const made = await world.workflow(`لوحة ${world.run}`, { schema: "workflow/1.0", nodes: [], edges: [] });
  const page = await world.page(world.admin, `/workflow/${made.id}`, { lang: "ar" });
  await expect(canvasOf(page, "ar")).toBeVisible();
  const type = AR.workflows.nodeType.notify;
  await page.getByRole("button", { name: filled(AR.canvas.palette.add, { type }), exact: true }).click();
  const step = stepOf(page, "notify", type, "ar");
  await expect(step).toBeVisible();
  const before = (await step.boundingBox())!;
  await dragBy(page, step, 150, 70);
  const after = (await step.boundingBox())!;
  expect(Math.abs(after.x - before.x - 150)).toBeLessThan(15);
  expect(Math.abs(after.y - before.y - 70)).toBeLessThan(15);
  await expect(page.getByText(AR.canvas.save.saved, { exact: true })).toBeVisible();
  const { nodes } = (await world.read(made.id)).document;
  expect(nodes).toHaveLength(1);
  expect(nodes[0].type).toBe("notify");
});

test("in the dark theme no screen complains", async () => {
  for (const screen of SCREENS) {
    let quiet: string[] = [];
    const page = await screen.open({ dark: true }, (p) => { quiet = complaints(p); });
    await expect(page.locator("html")).toHaveClass(/dark/);
    expect(quiet, screen.name).toEqual([]);
    await world.closePages();
  }
});

// ── accessibility ───────────────────────────────────────────────────────────

test("no serious accessibility problem on the four screens", async () => {
  // as e210-accessibility.spec.ts does it: contrast comes from the theme's
  // colours, so it is only written to the report
  const found: string[] = [];
  for (const screen of SCREENS) {
    const page = await screen.open({});
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    for (const v of violations) {
      const text = `${screen.name}: ${v.id} [${v.impact}] ${v.help}: ${v.nodes.slice(0, 4).map((n) => n.target.join(" ")).join(" | ")}`;
      if (v.id !== "color-contrast" && (v.impact === "serious" || v.impact === "critical")) found.push(text);
      else test.info().annotations.push({ type: "accessibility", description: text });
    }
    await world.closePages();
  }
  expect(found).toEqual([]);
});

// ── the background worker ───────────────────────────────────────────────────

test("only a platform admin sees how the background worker does", async () => {
  const heading = (page: Page) => page.getByRole("heading", { name: HEALTH.title, exact: true });
  const platform = await world.page({ state: USERS.platformAdmin.storage }, "/organisation");
  const panel = platform.locator("section").filter({ has: heading(platform) });
  await expect(panel.getByText(HEALTH.okTitle, { exact: true }).or(panel.getByText(HEALTH.lateTitle, { exact: true }))).toBeVisible();
  await expect(panel.getByRole("table", { name: HEALTH.queues }).getByRole("row")).toHaveCount(1 + Object.keys(HEALTH.queueName).length);
  const again = platform.waitForResponse((r) => r.url() === `${API_URL}/jobs/health`);
  await panel.getByRole("button", { name: HEALTH.refresh, exact: true }).click();
  expect((await again).status()).toBe(200);
  await expect(panel.getByRole("button", { name: HEALTH.refresh, exact: true })).toBeEnabled();

  // an organisation's admin, with every permission in it
  const asked: string[] = [];
  const page = await world.page(world.admin, "/organisation", {}, (p) => {
    p.on("request", (r) => { if (r.url().startsWith(`${API_URL}/jobs/`)) asked.push(r.url()); });
  });
  await expect(page.getByRole("region", { name: enOrganisation.teams.title, exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle"); // whatever its panels ask for, they have asked
  await expect(heading(page)).toHaveCount(0);
  expect(asked).toEqual([]);
  await refused(await world.admin.api.get("/jobs/health"), 403);
});

// ── what stays in the browser ───────────────────────────────────────────────

test("nothing of a draft or a task stays in the browser's storage, and no screen complains", async () => {
  const made = await world.workflow(`Quiet draft ${world.run}`, approvalDocument(
    await world.form({ name: `Quiet form ${world.run}`, fields: [{ key: "days", question: "Quiet question", type: "number", order: 0 }] }),
    { approvers: [{ kind: "manager" }] },
  ));
  let quiet: string[] = [];
  const builder = await world.page(world.admin, `/workflow/${made.id}`, {}, (p) => { quiet = complaints(p); });
  await stepOf(builder, "approval", "Approve the request").click();
  const settings = panelOf(builder).getByRole("region", { name: filled(S.label, { type: W.nodeType.approval }), exact: true });
  await settings.getByLabel(S.name, { exact: true }).fill("Quiet step");
  // looked at while it isn't saved yet, and after
  const unsaved = await keptBy(builder);
  await expectSaved(builder);
  await builder.getByRole("button", { name: C.header.check, exact: true }).click();
  await expect(builder.getByText(C.issues.none)).toBeVisible();
  await builder.getByRole("link", { name: C.header.back }).click();
  await expect(builder.getByRole("heading", { name: W.list.title, exact: true })).toBeVisible();
  for (const kept of [unsaved, await keptBy(builder)]) {
    expect(kept).toContain("permissions"); // it was really read
    expect(kept).not.toContain("Quiet");
    expect(kept).not.toContain("workflow/1.0");
  }
  expect(quiet).toEqual([]);

  const page = await world.page(boss, `/tasks/${task}`, {}, (p) => { quiet = complaints(p); });
  await expect(page.getByText(SECRET)).toBeVisible();
  await page.getByLabel(T.commentOptional, { exact: true }).fill("Quiet comment");
  const writing = await keptBy(page);
  await page.getByRole("link", { name: T.backToInbox }).click();
  await expect(page.getByRole("link").filter({ hasText: STEPS.ask })).toBeVisible();
  for (const kept of [writing, await keptBy(page)]) {
    for (const theirs of [SECRET, "Quiet comment", STEPS.ask, "Salma"]) expect(kept).not.toContain(theirs);
  }
  expect(quiet).toEqual([]);
});
