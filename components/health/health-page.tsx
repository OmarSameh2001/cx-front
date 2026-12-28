"use client";

// How the whole system is doing, for the platform's administrators: one
// sentence at the top, then what is behind it. Each problem says what it means
// for customers and what to do. The alert email about late jobs leads here.

import Link from "next/link";
import { Loader2, LockKeyhole, RefreshCw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { CheckGroup, HealthCheck, HealthJob, SystemHealth } from "@/dto/health/health";
import { formatLocale, translated } from "@/i18n/dynamic";
import { Advice, Panel, StatusIcon, StatusWord, type Tone } from "./parts";
import { useHealth, type Reading } from "./use-health";
import { inTrouble, toneOf, verdictOf } from "./verdict";

const GROUPS: CheckGroup[] = ["jobs", "services", "channels", "deployment"];
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [["day", 86_400], ["hour", 3_600], ["minute", 60], ["second", 1]];

/** Times and lengths of time in the reader's language, counted by the server's clock. */
function useTimes(checkedAt: string | null) {
  const locale = formatLocale(useLocale());
  const step = (seconds: number) => STEPS.find(([, size]) => seconds >= size) ?? STEPS[3];
  return {
    clock: (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium" }),
    length: (seconds: number) => {
      const whole = Math.max(0, Math.round(seconds));
      const [unit, size] = step(whole);
      return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(Math.floor(whole / size));
    },
    ago: (iso: string) => {
      const seconds = Math.max(0, Math.round((new Date(checkedAt ?? iso).getTime() - new Date(iso).getTime()) / 1000));
      const [unit, size] = step(seconds);
      return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-Math.floor(seconds / size), unit);
    },
  };
}
type Times = ReturnType<typeof useTimes>;

export default function HealthPage() {
  const { user } = useAuth();
  // nothing is asked for somebody else: the API would refuse it anyway
  return user?.is_platform_admin ? <Health /> : <NotForYou />;
}

function NotForYou() {
  const t = useTranslations("health.notForYou");
  const tc = useTranslations("common");
  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col items-center justify-center gap-4 bg-background px-4 text-center">
      <LockKeyhole className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
      <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{t("body")}</p>
      <Link href="/" className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90">
        {tc("goHome")}
      </Link>
    </div>
  );
}

function Health() {
  const t = useTranslations("health");
  const { reading, busy, refresh } = useHealth();
  const health = reading.kind === "ok" ? reading.health : null;
  const times = useTimes(health?.checked_at ?? null);
  // no longer a platform admin since signing in
  if (reading.kind === "denied") return <NotForYou />;

  return (
    <div className="min-h-screen min-w-0 flex-1 bg-muted/40">
      <div className="mx-auto flex max-w-4xl flex-col gap-4 px-4 py-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-60">
            <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
            <p className="text-sm text-muted-foreground">{t("intro")}</p>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={busy || reading.kind === "loading"}
            aria-busy={busy}
            className="inline-flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
            {busy ? t("refreshing") : t("refresh")}
          </button>
        </div>

        {reading.kind === "loading" && (
          <p className="py-10 text-center text-sm text-muted-foreground"><LoadingLabel label={t("loading")} /></p>
        )}
        {reading.kind === "failed" && <Failed reading={reading} times={times} />}
        {health && (
          <>
            <Headline health={health} />
            <p className="text-xs text-muted-foreground">
              {t("checkedAt", { time: times.clock(health.checked_at) })} · {t("autoRefresh")}
            </p>
            {GROUPS.map((group) => <Checks key={group} group={group} health={health} times={times} />)}
            <Queues health={health} times={times} />
            <Failures health={health} times={times} />
            <Workflows health={health} />
          </>
        )}
      </div>
    </div>
  );
}

/** One sentence for someone who isn't technical. */
function Banner({ tone, title, children }: { tone: Tone; title: string; children: React.ReactNode }) {
  const fine = tone === "ok";
  return (
    <div
      role={fine ? "status" : "alert"}
      className={`flex items-start gap-3 rounded-lg border p-4 ${fine ? "border-border bg-card" : "border-destructive/50 bg-destructive/10"}`}
    >
      <StatusIcon tone={tone} className="h-7 w-7" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-lg font-semibold text-foreground">{title}</p>
        {children}
      </div>
    </div>
  );
}

function Headline({ health }: { health: SystemHealth }) {
  const t = useTranslations("health.headline");
  const verdict = verdictOf(health);
  const tone: Tone = { running: "ok", attention: "warning", stopped: "down", down: "down", unknown: "unknown" }[verdict.kind] as Tone;
  return (
    <Banner tone={tone} title={verdict.kind === "attention" ? t("attention", { count: verdict.count }) : t(verdict.kind)}>
      <p className="text-sm text-foreground">{t(`${verdict.kind}Body`)}</p>
    </Banner>
  );
}

function Failed({ reading, times }: { reading: Extract<Reading, { kind: "failed" }>; times: Times }) {
  const t = useTranslations("health.failed");
  return (
    <Banner tone="down" title={t(reading.reason)}>
      <p className="text-sm text-foreground">{t(`${reading.reason}Body`)}</p>
      <p className="text-sm text-muted-foreground">
        {reading.last ? t("last", { time: times.clock(reading.last) }) : t("never")} {t("retrying")}
      </p>
    </Banner>
  );
}

function Checks({ group, health, times }: { group: CheckGroup; health: SystemHealth; times: Times }) {
  const t = useTranslations("health");
  const checks = health.checks.filter((c) => c.group === group);
  if (checks.length === 0 && group !== "jobs") return null;
  return (
    <Panel id={`health-${group}`} title={t(`group.${group}`)} hint={group === "jobs" ? t(`runner.${health.runner}`) : undefined}>
      <ul className="flex flex-col divide-y divide-border">
        {checks.map((c) => <CheckLine key={c.key} check={c} times={times} />)}
      </ul>
      {group === "jobs" && health.jobs.length > 0 && (
        <>
          <h3 className="text-sm font-semibold text-foreground">{t("jobs.title")}</h3>
          <ul className="flex flex-col divide-y divide-border">
            {health.jobs.map((j) => <JobLine key={j.name} job={j} trouble={inTrouble(j, health)} times={times} />)}
          </ul>
        </>
      )}
    </Panel>
  );
}

const names = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

function CheckLine({ check, times }: { check: HealthCheck; times: Times }) {
  const t = useTranslations("health");
  const { key, group, code, data } = check;
  const tone = toneOf(check);
  const problem = tone !== "ok" && tone !== "off";
  const issues = names(data.issues);
  const said = code ? translated(t, `found.${code}`, "") : "";
  const found = [
    said || null,
    issues.length > 0 ? issues.map((i) => translated(t, `issue.${i}`, i)).join(" · ") : null,
  ].filter(Boolean).join(" ");
  const details = [
    // nothing wrong, but worth saying: "loading now"
    !problem && said ? said : null,
    typeof data.last_at === "string" ? t("detail.lastSeen", { when: times.ago(data.last_at) }) : null,
    typeof data.latency_ms === "number" ? t("detail.latency", { ms: Math.round(data.latency_ms) }) : null,
    code !== "log_only" && names(data.providers).length > 0 ? t("detail.providers", { names: names(data.providers).join(", ") }) : null,
    data.current && data.expected && data.current !== data.expected
      ? t("detail.versions", { current: String(data.current), expected: String(data.expected) })
      : null,
  ].filter(Boolean);
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="text-sm font-medium text-foreground">{translated(t, `check.${key}.name`, key)}</span>
        <StatusWord tone={tone} word={t(`status.${tone}`)} />
      </div>
      {details.length > 0 && <p className="break-words text-xs text-muted-foreground">{details.join(" · ")}</p>}
      {problem && (
        <Advice
          found={found || null}
          means={tone === "unknown" ? t("unknownMeans") : translated(t, `check.${key}.means`, t("unknownMeans"))}
          fix={tone === "unknown" && group === "jobs" ? t("unknownJobFix") : translated(t, `check.${key}.fix`, "") || undefined}
          // for whoever repairs it; only where words don't say it already
          code={found ? null : code}
        />
      )}
    </li>
  );
}

const JOB_TONE: Record<string, Tone> = { ok: "ok", late: "warning", never: "waiting", off: "off" };

function JobLine({ job, trouble, times }: { job: HealthJob; trouble: boolean; times: Times }) {
  const t = useTranslations("health");
  const usual = JOB_TONE[job.status] ?? "unknown";
  const tone = trouble ? "warning" : usual;
  const word = usual === "ok" ? t("status.onTime") : usual === "warning" ? t("status.late")
    : usual === "waiting" ? t("status.never") : usual === "off" ? t("status.off") : t("status.unknown");
  const facts = [
    tone !== "off" && job.every_seconds > 0 ? t("jobs.every", { time: times.length(job.every_seconds) }) : null,
    job.last_run_at ? t("jobs.last", { when: times.ago(job.last_run_at) }) : tone === "unknown" ? t("jobs.lastUnknown") : null,
  ].filter(Boolean);
  return (
    <li className="py-2 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="text-sm text-foreground">{translated(t, `job.${job.name}.name`, job.name)}</span>
        <StatusWord tone={tone} word={word} />
      </div>
      {facts.length > 0 && <p className="text-xs text-muted-foreground">{facts.join(" · ")}</p>}
      {trouble && (
        <Advice means={translated(t, `job.${job.name}.late`, t("unknownMeans"))} fix={t("jobs.fix")} />
      )}
    </li>
  );
}

function Queues({ health, times }: { health: SystemHealth; times: Times }) {
  const t = useTranslations("health.queues");
  const tq = useTranslations("health.queue");
  if (health.queues.length === 0) return <Panel id="health-queues" title={t("title")}><NotCounted /></Panel>;
  return (
    <Panel id="health-queues" title={t("title")} hint={t("hint")}>
      <div className="overflow-x-auto">
        <table className="w-full table-auto text-sm" aria-labelledby="health-queues">
          <thead className="bg-muted text-xs font-semibold text-muted-foreground">
            <tr>
              {(["queue", "depth", "oldest", "status"] as const).map((c) => (
                <th key={c} scope="col" className="whitespace-nowrap p-2 text-start">{t(`columns.${c}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {health.queues.map((q) => (
              <tr key={q.name} className="border-b border-border last:border-b-0">
                <th scope="row" className="p-2 text-start font-normal text-foreground">{translated(tq, q.name, q.name)}</th>
                <td className="p-2 text-foreground">{q.depth}</td>
                <td className="whitespace-nowrap p-2 text-muted-foreground">
                  {q.depth === 0 || q.lag_seconds === null ? t("empty") : times.length(q.lag_seconds)}
                </td>
                <td className="whitespace-nowrap p-2">
                  <StatusWord
                    tone={q.status === "ok" ? "ok" : q.status === "warning" ? "warning" : "unknown"}
                    word={q.status === "ok" ? t("fine") : q.status === "warning" ? t("late") : String(q.status)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {health.queues.some((q) => q.status === "warning") && <Advice means={t("lateMeans")} fix={t("lateFix")} />}
    </Panel>
  );
}

function NotCounted() {
  const t = useTranslations("health");
  return <StatusWord tone="unknown" word={t("notCounted")} />;
}

function Failures({ health, times }: { health: SystemHealth; times: Times }) {
  const t = useTranslations("health.failures");
  const th = useTranslations("health");
  const failed = health.failed_jobs;
  // an empty list means nothing when the counting failed
  const counted = health.checks.find((c) => c.key === "system_database")?.status === "ok";
  return (
    <Panel id="health-failures" title={t("title")}>
      {failed.length === 0 && !counted ? (
        <NotCounted />
      ) : failed.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-foreground"><StatusIcon tone="ok" className="h-4 w-4" />{t("none")}</p>
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-border">
            {failed.map((f) => (
              <li key={f.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm first:pt-0 last:pb-0">
                <span className="text-foreground">{translated(th, `job.${f.name}.name`, f.name)}</span>
                <span className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
                  <StatusWord tone="warning" word={t("item", { count: f.count })} />
                  {f.last_at && t("last", { when: times.ago(f.last_at) })}
                </span>
              </li>
            ))}
          </ul>
          <Advice means={t("means")} fix={t("fix")} />
        </>
      )}
    </Panel>
  );
}

function Workflows({ health }: { health: SystemHealth }) {
  const t = useTranslations("health.workflows");
  const stopped = health.stopped_workflows_24h;
  return (
    <Panel id="health-workflows" title={t("title")}>
      <dl className="flex flex-col gap-2 text-sm">
        <div className="flex items-center justify-between gap-4">
          <dt className="text-foreground">{t("stopped")}</dt>
          <dd>{stopped === null ? <NotCounted /> : <StatusWord tone={stopped > 0 ? "warning" : "ok"} word={String(stopped)} />}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-foreground">{t("waiting")}</dt>
          <dd className="text-foreground">{health.waiting_workflows ?? <NotCounted />}</dd>
        </div>
      </dl>
      {!!stopped && <Advice means={t("stoppedMeans")} fix={t("stoppedFix")} />}
    </Panel>
  );
}
