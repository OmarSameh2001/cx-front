"use client";

// How the background worker is doing (T3.7.6), over every organisation:
// whether the deadline job is on time, each queue and failed jobs. Platform
// admins only; looks again each minute while the page is open.

import { useCallback, useEffect, useRef, useState } from "react";
import { CircleCheck, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { WorkerHealth } from "@/dto/workflow/worker-health";
import { formatLocale } from "@/i18n/dynamic";
import { WorkerHealthService } from "@/services/workflow/worker-health";
import { showErrorToast } from "@/utils/toaster/toaster";

const service = new WorkerHealthService();
const REFRESH_MS = 60_000;

export default function WorkerHealthPanel() {
  const t = useTranslations("organisation.workerHealth");
  const locale = useLocale();
  const { user } = useAuth();
  const isPlatform = !!user?.is_platform_admin;
  const [health, setHealth] = useState<WorkerHealth | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const inFlight = useRef(false);

  // `manual`: a click, answered with a spinner and, if it fails, a toast; the
  // look each minute stays quiet
  const load = useCallback(
    (manual: boolean) => {
      if (inFlight.current) return;
      inFlight.current = true;
      service
        .read()
        .then((h) => {
          setHealth(h);
          setFailed(false);
          setNow(Date.now());
        })
        .catch((e) => {
          setFailed(true);
          if (manual) showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
        })
        .finally(() => {
          inFlight.current = false;
          setBusy(false);
        });
    },
    [t],
  );

  function refresh() {
    if (inFlight.current) return;
    setBusy(true);
    load(true);
  }

  useEffect(() => {
    if (!isPlatform) return;
    load(false);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") load(false);
    }, REFRESH_MS);
    // back on the tab: look at once rather than wait for the next minute
    const onVisible = () => document.visibilityState === "visible" && load(false);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [isPlatform, load]);

  if (!isPlatform) return null;

  const words = (seconds: number) => {
    const s = Math.max(0, Math.round(seconds));
    if (s < 60) return t("duration.seconds", { count: s });
    if (s < 3600) return t("duration.minutes", { count: Math.floor(s / 60) });
    if (s < 86400) return t("duration.hours", { count: Math.floor(s / 3600) });
    return t("duration.days", { count: Math.floor(s / 86400) });
  };

  const when = (iso: string) => new Date(iso).toLocaleString(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" });

  let lastRun: string = t("lastRunUnknown");
  if (health?.deadlines_last_run_at) {
    const ago = (now - new Date(health.deadlines_last_run_at).getTime()) / 1000;
    lastRun = `${when(health.deadlines_last_run_at)} · ${ago < 60 ? t("justNow") : t("lastRunAgo", { time: words(ago) })}`;
  }

  return (
    <section
      aria-labelledby="worker-health-title"
      className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-6 flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="worker-health-title" className="text-lg font-semibold text-foreground">{t("title")}</h2>
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={busy}
          aria-busy={busy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm border border-border bg-background text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
          {busy ? t("refreshing") : t("refresh")}
        </button>
      </div>

      {!health && !failed && (
        <p className="text-sm text-muted-foreground">
          <LoadingLabel label={t("loading")} />
        </p>
      )}
      {failed && <p className="text-sm text-destructive">{t("loadFailed")}</p>}

      {health && (
        <>
          <div
            role={health.ok ? "status" : "alert"}
            className={[
              "flex items-start gap-3 rounded-md border p-3",
              health.ok ? "border-border bg-muted" : "border-destructive/50 bg-destructive/10",
            ].join(" ")}
          >
            {health.ok ? (
              <CircleCheck className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            ) : (
              <TriangleAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            )}
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className={`text-sm font-medium ${health.ok ? "text-foreground" : "text-destructive"}`}>
                {health.ok ? t("okTitle") : t("lateTitle")}
              </span>
              <span className="text-sm text-muted-foreground">{health.ok ? t("okBody") : t("lateBody")}</span>
            </div>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
            <div className="flex flex-col">
              <dt className="text-xs text-muted-foreground">{t("lastRun")}</dt>
              <dd className="text-foreground">{lastRun}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-muted-foreground">{t("failed")}</dt>
              <dd className={health.failed_jobs_24h > 0 ? "text-destructive font-medium" : "text-foreground"}>
                {health.failed_jobs_24h > 0 ? health.failed_jobs_24h : t("failedNone")}
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-muted-foreground">{t("runner")}</dt>
              <dd className="text-foreground">{t(`runnerKind.${health.runner}`)}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-muted-foreground">{t("checkedAt")}</dt>
              <dd className="text-foreground">{when(health.checked_at)}</dd>
            </div>
          </dl>

          <div className="overflow-x-auto">
            <table className="table-auto w-full text-sm">
              <caption className="sr-only">{t("queues")}</caption>
              <thead className="text-xs font-semibold uppercase text-muted-foreground bg-muted">
                <tr>
                  <th className="p-2 text-start whitespace-nowrap">{t("columns.queue")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("columns.depth")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("columns.oldest")}</th>
                </tr>
              </thead>
              <tbody>
                {health.queues.map((q) => (
                  <tr key={q.name} className="hover:bg-accent hover:text-accent-foreground">
                    <td className="p-2 whitespace-nowrap">{t(`queueName.${q.name}`)}</td>
                    <td className="p-2 whitespace-nowrap">{q.depth}</td>
                    <td className="p-2 whitespace-nowrap text-muted-foreground">
                      {q.lag_seconds === null || q.depth === 0 ? t("empty") : words(q.lag_seconds)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
