import { expect as baseExpect, test, type Page } from "@playwright/test";

import { verdictOf } from "../components/health/verdict";
import type { SystemHealth } from "../dto/health/health";
import ar from "../messages/ar/health.json";
import en from "../messages/en/health.json";
import enNavigation from "../messages/en/navigation.json";
import { expectNoSidewaysScroll, speak } from "./forms-e29";
import { API_URL, USERS } from "./users";

// The health page (M3 check): one sentence at the top, what is behind it, and
// what to do about each problem. GET /system/health is answered here, since
// the real one can't be made to stop its jobs or lose its Redis; the last test
// reads the real one. Nothing is written anywhere.

const expect = baseExpect.configure({ timeout: 15_000 });
const URL_HEALTH = `${API_URL}/system/health`;

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

/** Everything fine, unless `change` says otherwise. */
function health(change: (h: SystemHealth) => void = () => {}): SystemHealth {
  const check = (group: SystemHealth["checks"][number]["group"], key: string, data = {}, status: "ok" | "off" = "ok") =>
    ({ key, group, status, code: null, data });
  const h: SystemHealth = {
    checked_at: ago(0),
    status: "ok",
    runner: "inline",
    checks: [
      check("jobs", "scheduler"), check("jobs", "worker", {}, "off"),
      check("services", "database", { latency_ms: 41.7 }), check("services", "system_database"), check("services", "redis"),
      check("services", "storage"), check("services", "grading_model"),
      check("channels", "email", { providers: ["brevo"] }), check("channels", "sms", {}, "off"), check("channels", "whatsapp", {}, "off"),
      check("channels", "slack", {}, "off"), check("channels", "teams", {}, "off"),
      check("deployment", "row_level_security"), check("deployment", "migrations", { current: "abc", expected: "abc" }),
      check("deployment", "production_settings", { issues: [] }),
    ],
    jobs: [
      { name: "workflows.run", every_seconds: 60, last_run_at: ago(20), status: "ok" },
      { name: "notifications.deliver", every_seconds: 60, last_run_at: ago(20), status: "ok" },
    ],
    queues: [
      { name: "events", depth: 0, lag_seconds: null, status: "ok" },
      { name: "deliveries", depth: 2, lag_seconds: 5, status: "ok" },
    ],
    failed_jobs: [],
    stopped_workflows_24h: 0,
    waiting_workflows: 3,
  };
  change(h);
  return h;
}

const put = (h: SystemHealth, key: string, change: object) => Object.assign(h.checks.find((c) => c.key === key)!, change);

/** Answers with `now.reply` as it is at each reading; "down": no answer at all. */
async function answer(page: Page, first: SystemHealth | "down") {
  const now: { reply: SystemHealth | "down"; asked: number } = { reply: first, asked: 0 };
  await page.route(URL_HEALTH, async (route) => {
    now.asked += 1;
    if (now.reply === "down") await route.abort("connectionrefused");
    else await route.fulfill({ json: now.reply });
  });
  return now;
}

const line = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });

test.describe("a platform admin", () => {
  test.use({ storageState: USERS.platformAdmin.storage });

  test("all is well: it says so, and is in the menu", async ({ page }) => {
    await answer(page, health());
    await page.goto("/");
    await page.getByRole("link", { name: enNavigation.health, exact: true }).click();
    await expect(page).toHaveURL(/\/health$/);
    await expect(page.getByRole("heading", { name: en.title, level: 1 })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: en.headline.running })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: en.means })).toHaveCount(0);
    await expect(page.getByText(en.means)).toHaveCount(0);
    await expect(line(page, en.check.database.name).first()).toContainText("42 ms");
    await expect(line(page, en.check.sms.name)).toContainText(en.status.off);
    await expect(line(page, en.job.workflows.run.name)).toContainText(en.status.onTime);
    await expect(page.getByText(/^Checked at /)).toBeVisible();
  });

  test("the tick stopped: the sentence, what customers notice, and what to do", async ({ page }) => {
    await answer(page, health((h) => {
      h.status = "down";
      put(h, "scheduler", { status: "down", code: "late", data: { last_at: ago(36 * 60) } });
      h.jobs = h.jobs.map((j) => ({ ...j, status: "late", last_run_at: ago(36 * 60) }));
      h.queues[0] = { name: "events", depth: 8, lag_seconds: 36 * 60, status: "warning" };
      h.failed_jobs = [{ name: "notifications.deliver", count: 2, last_at: ago(3600) }];
      h.stopped_workflows_24h = 1;
    }));
    await page.goto("/health");
    await expect(page.getByRole("alert").filter({ hasText: en.headline.stopped })).toBeVisible();
    const scheduler = line(page, en.check.scheduler.name).first();
    await expect(scheduler).toContainText(en.status.down);
    await expect(scheduler).toContainText(en.check.scheduler.means);
    await expect(scheduler).toContainText("/internal/jobs/tick");
    await expect(line(page, en.job.workflows.run.name)).toContainText("36 minutes ago");
    await expect(line(page, en.job.workflows.run.name)).toContainText(en.job.workflows.run.late);
    await expect(page.getByRole("row").filter({ hasText: en.queue.events })).toContainText("36 minutes");
    await expect(page.getByText("Failed 2 times")).toBeVisible();
    await expect(page.getByText(en.workflows.stoppedMeans)).toBeVisible();
    await expect(page.getByText(en.headline.running, { exact: true })).toHaveCount(0);
  });

  test("without Redis nobody knows whether the jobs run: that is never shown as fine", async ({ page }) => {
    await answer(page, health((h) => {
      h.status = "warning";
      put(h, "redis", { status: "off", code: "not_set_up" });
      put(h, "scheduler", { status: "warning", code: "unknown", data: { last_at: null } });
      h.jobs = h.jobs.map((j) => ({ ...j, status: "unknown", last_run_at: null }));
    }));
    await page.goto("/health");
    await expect(page.getByRole("alert").filter({ hasText: en.headline.unknown })).toBeVisible();
    await expect(page.getByText(en.headline.running, { exact: true })).toHaveCount(0);
    await expect(line(page, en.check.scheduler.name).first()).toContainText(en.status.unknown);
    await expect(line(page, en.check.scheduler.name).first()).toContainText(en.unknownJobFix);
    await expect(line(page, en.job.workflows.run.name)).toContainText(en.status.unknown);
    await expect(line(page, en.job.workflows.run.name)).toContainText(en.jobs.lastUnknown);
  });

  test("what couldn't be counted isn't shown as none", async ({ page }) => {
    await answer(page, health((h) => {
      h.status = "down";
      put(h, "system_database", { status: "down", code: "timeout" });
      put(h, "row_level_security", { status: "down", code: "timeout" });
      Object.assign(h, { queues: [], failed_jobs: [], stopped_workflows_24h: null, waiting_workflows: null });
    }));
    await page.goto("/health");
    await expect(page.getByRole("alert").filter({ hasText: en.headline.down })).toBeVisible();
    await expect(page.getByText(en.notCounted, { exact: true })).toHaveCount(4);
    await expect(page.getByText(en.failures.none)).toHaveCount(0);
    // no answer isn't the same as a leak
    await expect(line(page, en.check.row_level_security.name)).toContainText(en.status.unknown);
    await expect(page.getByText(en.check.row_level_security.means)).toHaveCount(0);
  });

  test("a leak risk and a channel that only logs are said in words", async ({ page }) => {
    await answer(page, health((h) => {
      h.status = "down";
      put(h, "row_level_security", { status: "down", code: "bypassed" });
      put(h, "email", { status: "warning", code: "log_only", data: { providers: ["log"] } });
      put(h, "production_settings", { status: "warning", code: "insecure", data: { issues: ["insecure_cookies", "some_new_code"] } });
    }));
    await page.goto("/health");
    await expect(page.getByRole("alert").filter({ hasText: en.headline.down })).toBeVisible();
    await expect(line(page, en.check.row_level_security.name)).toContainText(en.found.bypassed);
    await expect(line(page, en.check.email.name).first()).toContainText(en.found.log_only);
    await expect(line(page, en.check.production_settings.name)).toContainText(en.issue.insecure_cookies);
    // a code with no words yet still shows
    await expect(line(page, en.check.production_settings.name)).toContainText("some_new_code");
  });

  test("the API goes down: the old numbers go, and it comes back by itself", async ({ page }) => {
    await page.clock.install();
    const now = await answer(page, health());
    await page.goto("/health");
    await expect(page.getByText(en.headline.running, { exact: true })).toBeVisible();

    now.reply = "down";
    await page.clock.fastForward(31_000);
    await expect(page.getByRole("alert").filter({ hasText: en.failed.unreachable })).toBeVisible();
    await expect(page.getByText(/^The last answer came at /)).toBeVisible();
    await expect(page.getByText(en.headline.running, { exact: true })).toHaveCount(0);
    await expect(page.getByText(en.check.database.name, { exact: true })).toHaveCount(0);

    now.reply = health();
    await page.getByRole("button", { name: en.refresh, exact: true }).click();
    await expect(page.getByText(en.headline.running, { exact: true })).toBeVisible();
    const asked = now.asked;
    await page.clock.fastForward(31_000);
    await expect.poll(() => now.asked).toBeGreaterThan(asked);
  });

  test("the API answers with an error", async ({ page }) => {
    await page.route(URL_HEALTH, (route) => route.fulfill({ status: 500, json: { detail: "secret words" } }));
    await page.goto("/health");
    await expect(page.getByRole("alert").filter({ hasText: en.failed.error })).toBeVisible();
    await expect(page.getByText("secret words")).toHaveCount(0);
  });

  test("on a phone and in Arabic", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await speak(page, "ar");
    await answer(page, health((h) => {
      h.status = "warning";
      put(h, "migrations", { status: "down", code: "behind", data: { current: "5c6d7e8f9a0b", expected: "6d7e8f9a0b1c" } });
      h.queues[0] = { name: "events", depth: 800, lag_seconds: 7200, status: "warning" };
    }));
    await page.goto("/health");
    await expect(page.getByRole("heading", { name: ar.title, level: 1 })).toBeVisible();
    await expect(page.getByText(ar.check.migrations.means)).toBeVisible();
    await expect(page.getByText("6d7e8f9a0b1c")).toBeVisible();
    await expectNoSidewaysScroll(page, "the health page on a phone");
  });

  test("the real one answers, and names nobody", async ({ page }) => {
    const reply = page.waitForResponse((r) => r.url() === URL_HEALTH);
    await page.goto("/health");
    const response = await reply;
    expect(response.status()).toBe(200);
    const body = (await response.json()) as SystemHealth;
    expect(body.checks.map((c) => c.key)).toEqual(expect.arrayContaining(["scheduler", "database", "redis", "email", "row_level_security"]));
    expect(JSON.stringify(body)).not.toMatch(/acme|@|postgres(ql)?:\/\/|rediss?:\/\//i);
    await expect(page.getByText(/^Checked at /)).toBeVisible();
    // every line has words of its own, not only a code
    for (const check of body.checks) expect(Object.keys(en.check), check.key).toContain(check.key);
  });
});

test.describe("an organisation's admin", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("has no such menu entry, and is told the page isn't theirs", async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (r) => { if (r.url() === URL_HEALTH) asked.push(r.url()); });
    await page.goto("/health");
    await expect(page.getByRole("heading", { name: en.notForYou.title })).toBeVisible();
    await expect(page.getByRole("link", { name: enNavigation.employees, exact: true })).toBeVisible(); // the menu is there
    await expect(page.getByRole("link", { name: enNavigation.health, exact: true })).toHaveCount(0);
    expect(asked).toEqual([]);
    expect((await page.request.get(URL_HEALTH)).status()).toBe(403);
  });
});

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("is sent away", async ({ page }) => {
    await page.goto("/health");
    await expect(page).not.toHaveURL(/\/health/);
  });
});

// needs no page: the sentence follows from the answer
test.describe("the sentence", () => {
  const kind = (change: (h: SystemHealth) => void) => verdictOf(health(change)).kind;

  test("the worst comes first, and unknown is never running", () => {
    expect(kind(() => {})).toBe("running");
    expect(kind((h) => put(h, "worker", { status: "down" }))).toBe("stopped");
    expect(kind((h) => { put(h, "scheduler", { status: "down" }); put(h, "redis", { status: "down" }); })).toBe("stopped");
    expect(kind((h) => put(h, "redis", { status: "down" }))).toBe("down");
    expect(kind((h) => { h.status = "down"; })).toBe("unknown"); // worse than anything it lists
    expect(kind((h) => put(h, "scheduler", { status: "warning", code: "unknown" }))).toBe("unknown");
    expect(kind((h) => put(h, "redis", { status: "half-asleep" }))).toBe("unknown");
    expect(kind((h) => { h.stopped_workflows_24h = null; })).toBe("unknown");
    expect(kind((h) => put(h, "email", { status: "warning" }))).toBe("attention");
    expect(kind((h) => { h.jobs[0].status = "unknown"; })).toBe("unknown");
    expect(kind((h) => { h.status = "warning"; })).toBe("unknown");
    // a new server: the jobs haven't had their turn yet, and the API says that is fine
    expect(kind((h) => { h.jobs[0].status = "never"; })).toBe("running");
    expect(kind((h) => { h.jobs[0].status = "never"; h.status = "warning"; })).toBe("attention");
  });

  test("it counts what needs attention", () => {
    expect(verdictOf(health((h) => {
      h.status = "warning";
      put(h, "email", { status: "warning" });
      h.queues[0].status = "warning";
      h.stopped_workflows_24h = 4;
    }))).toEqual({ kind: "attention", count: 3 });
  });
});
