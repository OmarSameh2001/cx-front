"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Ban, CircleCheck, ListTree, Loader2, RefreshCw, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import CustomPagination from "@/components/table/parts/pagination";
import { useWhen } from "@/components/workflow/tasks/task-text";
import { RUN_STATUSES, type RunStatus, type StuckRun, type WorkflowRun } from "@/dto/workflow/instance";
import { WorkflowRunService } from "@/services/workflow/runs";
import { showConfirmToast, showLoadingError, showLoadingSuccess, showLoadingToast } from "@/utils/toaster/toaster";
import { RunStatusBadge } from "./run-status";

const service = new WorkflowRunService();

type Tab = "attention" | "all";
type Row = WorkflowRun & Partial<Pick<StuckRun, "reason">>;
type Action = "retry" | "cancel";

const COLUMNS = ["workflow", "form", "step", "status", "reason", "started", "updated"] as const;

const plainButton =
  "inline-flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11";
const rowButton =
  "inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11";

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={[
        "rounded-md border px-4 py-2 text-sm font-medium transition-colors pointer-coarse:min-h-11",
        active
          ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
          : "border-border bg-background text-foreground hover:bg-accent",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

// The runs of the organisation's workflows (T4.1.1, T4.1.2): those that need
// somebody, or all of them, and trying one again or stopping it for good.
export default function RunsList() {
  const t = useTranslations("workflows.runs");
  const tc = useTranslations("common");
  const tn = useTranslations("workflows.nodeType");
  const { isAdmin, permissions } = useAuth();
  const canAct = isAdmin || !!permissions["workflows:publish"];
  const when = useWhen();
  const [tab, setTab] = useState<Tab>("attention");
  const [status, setStatus] = useState<RunStatus | "">("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<{ id: number; action: Action } | null>(null);

  const requestKey = `${tab}|${status}|${page}|${perPage}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; items: Row[]; total: number; failed: boolean } | null>(null);
  const loading = loaded?.key !== requestKey;
  const rows = loaded?.items ?? [];
  const total = loaded?.total ?? 0;

  useEffect(() => {
    let cancelled = false;
    const key = requestKey;
    const paging = { limit: perPage, offset: (page - 1) * perPage };
    const read: Promise<{ items: Row[]; total: number }> =
      tab === "attention" ? service.stuck(paging) : service.list({ ...paging, status: status || undefined });
    read
      .then((res) => {
        if (cancelled) return;
        // the last one of this page was dealt with: to the last page there is
        if (res.items.length === 0 && page > 1 && res.total > 0) setPage(Math.max(1, Math.ceil(res.total / perPage)));
        else setLoaded({ key, items: res.items, total: res.total, failed: false });
      })
      .catch(() => !cancelled && setLoaded({ key, items: [], total: 0, failed: true }));
    return () => {
      cancelled = true;
    };
  }, [requestKey, tab, status, page, perPage]);

  const choose = (next: Tab) => {
    setTab(next);
    setPage(1);
  };

  async function act(run: Row, action: Action) {
    setBusy({ id: run.id, action });
    const toastId = showLoadingToast(t(`${action}.working`));
    try {
      await service[action](run.id);
      showLoadingSuccess(toastId, t(`${action}.done`));
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : t(`${action}.failed`));
    } finally {
      setBusy(null);
      // also when refused: it changed since it was read
      setReload((n) => n + 1);
    }
  }

  const askToCancel = (run: Row) =>
    showConfirmToast({
      title: t("cancel.title"),
      message: t("cancel.body", { name: run.workflow_name }),
      confirmText: t("cancel.confirm"),
      cancelText: t("cancel.keep"),
      onConfirm: () => void act(run, "cancel"),
    });

  const reasonOf = (run: Row): string => {
    if (run.error_message) return run.error_message;
    if (run.reason) return t(`reason.${run.reason}`);
    if (run.status === "waiting" && run.wake_at) return t("goesOn", { when: when(run.wake_at) });
    return run.outcome && run.outcome !== "completed" ? t(`outcome.${run.outcome}`) : "—";
  };

  const totalPages = Math.max(1, Math.ceil(total / perPage));

  return (
    <div className="min-h-screen min-w-0 flex-1 space-y-4 p-6">
      <Link
        href="/workflow"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
        {t("back")}
      </Link>

      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label={t("show")} className="flex flex-wrap gap-2">
          <TabButton active={tab === "attention"} onClick={() => choose("attention")}>{t("tabs.attention")}</TabButton>
          <TabButton active={tab === "all"} onClick={() => choose("all")}>{t("tabs.all")}</TabButton>
        </div>
        {tab === "all" && (
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as RunStatus | "");
              setPage(1);
            }}
            aria-label={t("filterStatus")}
            className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground hover:bg-accent"
          >
            <option value="">{t("allStatuses")}</option>
            {RUN_STATUSES.map((s) => (
              <option key={s} value={s}>{t(`status.${s}`)}</option>
            ))}
          </select>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-5 xs:px-7">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-card-foreground">{t("title")}</h1>
            <p className="text-sm text-muted-foreground">{t(tab === "attention" ? "attentionHint" : "allHint")}</p>
          </div>
          <button type="button" onClick={() => setReload((n) => n + 1)} disabled={loading} aria-busy={loading} className={plainButton}>
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            {t("refresh")}
          </button>
        </header>
        <div className="p-3">
          <div className="overflow-x-auto">
            {loading ? (
              <p className="py-5 text-center text-sm text-muted-foreground">
                <LoadingLabel label={tc("loading")} />
              </p>
            ) : loaded?.failed ? (
              <div role="alert" className="flex flex-col items-center gap-3 py-8 text-sm">
                <p className="text-destructive">{t("loadFailed")}</p>
                <button type="button" onClick={() => setReload((n) => n + 1)} className={plainButton}>{tc("retry")}</button>
              </div>
            ) : rows.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                {tab === "attention" ? (
                  <CircleCheck className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <ListTree className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
                )}
                <p className="max-w-md text-sm text-muted-foreground">
                  {t(tab === "attention" ? "emptyAttention" : status ? "emptyFiltered" : "emptyAll")}
                </p>
              </div>
            ) : (
              <table className="w-full table-auto text-sm">
                <thead className="bg-muted text-xs font-semibold uppercase text-muted-foreground">
                  <tr>
                    {COLUMNS.map((c) => (
                      <th key={c} className="whitespace-nowrap p-2 text-start">{t(`columns.${c}`)}</th>
                    ))}
                    {canAct && <th className="whitespace-nowrap p-2 text-start">{tc("actions")}</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((run) => (
                    <tr key={run.id} className="align-top hover:bg-accent hover:text-accent-foreground">
                      <td className="min-w-40 max-w-64 p-2">
                        <Link href={`/workflow/${run.workflow_id}`} className="break-words font-medium text-foreground hover:underline">
                          <bdi>{run.workflow_name}</bdi>
                        </Link>
                        <p className="text-xs text-muted-foreground">{t("run", { id: String(run.id), version: run.version })}</p>
                        {run.parent_id !== null && (
                          <p className="text-xs text-muted-foreground">{t("startedBy", { id: String(run.parent_id) })}</p>
                        )}
                      </td>
                      <td className="min-w-32 max-w-56 break-words p-2 text-muted-foreground">
                        {run.form_name ? <bdi>{run.form_name}</bdi> : "—"}
                      </td>
                      <td className="min-w-32 max-w-56 break-words p-2">
                        <bdi>{run.step.title || (run.step.type ? tn(run.step.type) : "—")}</bdi>
                      </td>
                      <td className="whitespace-nowrap p-2"><RunStatusBadge status={run.status} /></td>
                      <td className="min-w-52 max-w-80 break-words p-2" dir="auto">{reasonOf(run)}</td>
                      <td className="whitespace-nowrap p-2 text-muted-foreground">{when(run.started_at)}</td>
                      <td className="whitespace-nowrap p-2 text-muted-foreground">{when(run.updated_at)}</td>
                      {canAct && (
                        <td className="whitespace-nowrap p-2">
                          <div className="flex items-center gap-2">
                            {run.status === "failed" && (
                              <button
                                type="button"
                                onClick={() => void act(run, "retry")}
                                disabled={busy !== null}
                                aria-busy={busy?.id === run.id && busy.action === "retry"}
                                aria-label={t("retry.label", { id: String(run.id) })}
                                className={rowButton}
                              >
                                {busy?.id === run.id && busy.action === "retry" ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                {t("retry.button")}
                              </button>
                            )}
                            {(run.status === "failed" || run.status === "running" || run.status === "waiting") && (
                              <button
                                type="button"
                                onClick={() => askToCancel(run)}
                                disabled={busy !== null}
                                aria-busy={busy?.id === run.id && busy.action === "cancel"}
                                aria-label={t("cancel.label", { id: String(run.id) })}
                                className={`${rowButton} hover:text-destructive`}
                              >
                                {busy?.id === run.id && busy.action === "cancel" ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                {t("cancel.button")}
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
        <CustomPagination
          currentPage={page}
          totalPages={totalPages}
          hasNextPage={page < totalPages}
          itemsPerPage={perPage}
          setItemsPerPage={(n) => {
            setPerPage(n);
            setPage(1);
          }}
          setCurrentPage={setPage}
        />
      </div>
    </div>
  );
}
