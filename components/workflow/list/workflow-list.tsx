"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Archive, FolderOpen, History, LayoutTemplate, ListTree, Loader2, Plus, Search, Workflow } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { PermissionGate } from "@/components/protection/authorization";
import CustomPagination from "@/components/table/parts/pagination";
import { LoadingLabel } from "@/components/loading/loading-label";
import { HistoryDialog } from "@/components/workflow/list/history-dialog";
import { NewWorkflowDialog } from "@/components/workflow/list/new-workflow-dialog";
import { TemplateDialog } from "@/components/workflow/list/template-dialog";
import { StatusBadge } from "@/components/workflow/list/status-badge";
import type { WorkflowStatus, WorkflowSummary } from "@/dto/workflow/workflow";
import { formatLocale } from "@/i18n/dynamic";
import { WorkflowService } from "@/services/workflow/workflows";
import {
  showConfirmToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
} from "@/utils/toaster/toaster";

const service = new WorkflowService();

const STATUSES: WorkflowStatus[] = ["draft", "live", "retired"];

const iconButton =
  "inline-flex items-center justify-center p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

// The organisation's workflows (T3.7.1): search, filter by status, create,
// open, version history and retire.
export default function WorkflowList() {
  const t = useTranslations("workflows.list");
  const tc = useTranslations("common");
  const ts = useTranslations("workflows.status");
  const locale = useLocale();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<WorkflowStatus | "">("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [reload, setReload] = useState(0);
  const [creating, setCreating] = useState<"new" | "template" | null>(null);
  const [history, setHistory] = useState<{ id: number; name: string } | null>(null);
  const [retiring, setRetiring] = useState<number | null>(null);
  const closeHistory = useCallback(() => setHistory(null), []);

  // search as the user types, without a request per key
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const requestKey = `${query}|${status}|${page}|${perPage}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; items: WorkflowSummary[]; total: number; failed: boolean } | null>(null);
  const loading = loaded?.key !== requestKey;
  const rows = loaded?.items ?? [];
  const total = loaded?.total ?? 0;

  useEffect(() => {
    let cancelled = false;
    const key = requestKey;
    service
      .list({ q: query || undefined, status: status || undefined, limit: perPage, offset: (page - 1) * perPage })
      .then((res) => !cancelled && setLoaded({ key, items: res.items, total: res.total, failed: false }))
      .catch(() => !cancelled && setLoaded({ key, items: [], total: 0, failed: true }));
    return () => {
      cancelled = true;
    };
  }, [requestKey, query, status, page, perPage]);

  function retire(w: WorkflowSummary) {
    showConfirmToast({
      title: t("retireTitle"),
      message: t("retireBody", { name: w.name }),
      confirmText: t("retireConfirm"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        setRetiring(w.id);
        const toastId = showLoadingToast(t("retiring"));
        try {
          await service.retire(w.id);
          showLoadingSuccess(toastId, t("retired"));
          setReload((n) => n + 1);
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("retireFailed"));
        } finally {
          setRetiring(null);
        }
      },
    });
  }

  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const filtered = query !== "" || status !== "";
  const columns = ["name", "description", "status", "version", "updated"] as const;

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-48 max-w-md">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            className="w-full ps-9 pe-3 py-2 rounded-md border border-border bg-background text-sm text-foreground"
          />
        </div>
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as WorkflowStatus | "");
            setPage(1);
          }}
          aria-label={t("filterStatus")}
          className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground hover:bg-accent"
        >
          <option value="">{t("allStatuses")}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {ts(s)}
            </option>
          ))}
        </select>
      </div>

      <div className="col-span-full bg-card shadow-xs rounded-xl border border-border overflow-hidden">
        <header className="px-4 xs:px-7 py-5 border-b border-border flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-semibold text-xl text-card-foreground">{t("title")}</h1>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/workflow/runs"
              className="inline-flex items-center gap-2 border border-border bg-background hover:bg-accent text-foreground px-4 py-2 rounded"
            >
              <ListTree className="h-4 w-4" aria-hidden="true" />
              {t("runs")}
            </Link>
            <PermissionGate permission="workflows:update">
              <button
                type="button"
                onClick={() => setCreating("template")}
                className="inline-flex items-center gap-2 border border-border bg-background hover:bg-accent text-foreground px-4 py-2 rounded cursor-pointer"
              >
                <LayoutTemplate className="h-4 w-4" aria-hidden="true" />
                {t("templates.open")}
              </button>
              <button
                type="button"
                onClick={() => setCreating("new")}
                className="inline-flex items-center gap-2 bg-primary hover:bg-primary/90 text-primary-foreground px-4 py-2 rounded cursor-pointer"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t("new")}
              </button>
            </PermissionGate>
          </div>
        </header>
        <div className="p-3">
          <div className="overflow-x-auto">
            {loading ? (
              <p className="py-5 text-center text-sm text-muted-foreground">
                <LoadingLabel label={tc("loading")} />
              </p>
            ) : loaded?.failed ? (
              <div className="py-8 flex flex-col items-center gap-3 text-sm">
                <p className="text-destructive">{t("loadFailed")}</p>
                <button
                  type="button"
                  onClick={() => setReload((n) => n + 1)}
                  className="px-3 py-1.5 rounded-md border border-border bg-background text-foreground hover:bg-accent"
                >
                  {t("retry")}
                </button>
              </div>
            ) : rows.length === 0 ? (
              <div className="py-10 px-4 flex flex-col items-center gap-3 text-center">
                <Workflow className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <p className="max-w-md text-sm text-muted-foreground">{filtered ? t("emptyFiltered") : t("empty")}</p>
              </div>
            ) : (
              <table className="table-auto w-full">
                <thead className="text-xs font-semibold uppercase text-muted-foreground bg-muted">
                  <tr>
                    {columns.map((c) => (
                      <th key={c} className="p-2 whitespace-nowrap text-start">
                        {t(`columns.${c}`)}
                      </th>
                    ))}
                    <th className="p-2 whitespace-nowrap text-start">{tc("actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((w) => (
                    <tr key={w.id} className="hover:bg-accent hover:text-accent-foreground">
                      <td className="p-2 max-w-64">
                        <Link href={`/workflow/${w.id}`} className="font-medium text-foreground hover:underline break-words">
                          <bdi>{w.name}</bdi>
                        </Link>
                      </td>
                      <td className="p-2 max-w-80 text-muted-foreground">
                        <span className="line-clamp-2 break-words">
                          {w.description ? <bdi>{w.description}</bdi> : t("noDescription")}
                        </span>
                      </td>
                      <td className="p-2 whitespace-nowrap">
                        <StatusBadge status={w.status} />
                      </td>
                      <td className="p-2 whitespace-nowrap">
                        {w.version ? t("versionNumber", { number: w.version }) : <span className="text-muted-foreground">{t("noVersion")}</span>}
                      </td>
                      <td className="p-2 whitespace-nowrap text-muted-foreground">
                        {new Date(w.updated_at).toLocaleString(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" })}
                      </td>
                      <td className="p-2 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          <Link
                            href={`/workflow/${w.id}`}
                            title={t("open", { name: w.name })}
                            aria-label={t("open", { name: w.name })}
                            className={iconButton}
                          >
                            <FolderOpen className="h-5 w-5" aria-hidden="true" />
                          </Link>
                          <button
                            type="button"
                            title={t("history", { name: w.name })}
                            aria-label={t("history", { name: w.name })}
                            onClick={() => setHistory({ id: w.id, name: w.name })}
                            className={iconButton}
                          >
                            <History className="h-5 w-5" aria-hidden="true" />
                          </button>
                          {w.status === "live" && (
                            <PermissionGate permission="workflows:publish">
                              <button
                                type="button"
                                title={t("retire", { name: w.name })}
                                aria-label={t("retire", { name: w.name })}
                                disabled={retiring !== null}
                                aria-busy={retiring === w.id}
                                onClick={() => retire(w)}
                                className={`${iconButton} hover:text-destructive`}
                              >
                                {retiring === w.id ? (
                                  <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Archive className="h-5 w-5" aria-hidden="true" />
                                )}
                              </button>
                            </PermissionGate>
                          )}
                        </div>
                      </td>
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

      {creating === "new" && <NewWorkflowDialog onClose={() => setCreating(null)} />}
      {creating === "template" && <TemplateDialog onClose={() => setCreating(null)} />}
      {history && <HistoryDialog id={history.id} name={history.name} onClose={closeHistory} />}
    </div>
  );
}
