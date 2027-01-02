"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChartColumn, Database, FolderOpen, Loader2, Pencil, Plus, Search, Trash2, WandSparkles } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { PermissionGate } from "@/components/protection/authorization";
import CustomPagination from "@/components/table/parts/pagination";
import type { DashboardRead, DashboardSummary } from "@/dto/visualisation/dashboard";
import { formatLocale } from "@/i18n/dynamic";
import { DashboardService } from "@/services/visualisation/dashboards";
import {
  showErrorToast, showLoadingError, showLoadingSuccess, showLoadingToast, showSuccessToast,
} from "@/utils/toaster/toaster";
import { useQuestion } from "../use-question";
import { DashboardDialog, NAME_MAX } from "./dashboard-dialog";
import { ReadyMadeDialog } from "./ready-made-dialog";

const service = new DashboardService();

const iconLink =
  "inline-flex cursor-pointer items-center justify-center p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

// The dashboards this person can see (T3.8.7): search, create, open, rename
// and delete, and the ready-made ones of each form.
export default function DashboardList() {
  const t = useTranslations("visualisation.list");
  const td = useTranslations("visualisation.dialog");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const ask = useQuestion();
  const { permissions, isAdmin } = useAuth();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [reload, setReload] = useState(0);
  const [creating, setCreating] = useState(false);
  const [picking, setPicking] = useState(false);
  const [renaming, setRenaming] = useState<DashboardRead | null>(null);
  // the row something is happening to
  const [busy, setBusy] = useState<{ id: number; what: "rename" | "delete" } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // search as the user types, without a request per key
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const requestKey = `${query}|${page}|${perPage}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; items: DashboardSummary[]; total: number; failed: boolean } | null>(null);
  const loading = loaded?.key !== requestKey;
  const rows = loaded?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((loaded?.total ?? 0) / perPage));

  useEffect(() => {
    let cancelled = false;
    const key = requestKey;
    service
      .list({ q: query || undefined, limit: perPage, offset: (page - 1) * perPage })
      .then((res) => {
        if (cancelled) return;
        // the last one of the last page was deleted: the page before
        if (res.items.length === 0 && page > 1 && res.total > 0) return setPage(Math.max(1, Math.ceil(res.total / perPage)));
        setLoaded({ key, items: res.items, total: res.total, failed: false });
      })
      .catch(() => !cancelled && setLoaded({ key, items: [], total: 0, failed: true }));
    return () => {
      cancelled = true;
    };
  }, [requestKey, query, page, perPage]);

  // read first: a rename is a save over what is stored now
  async function startRename(d: DashboardSummary) {
    setBusy({ id: d.id, what: "rename" });
    try {
      const read = await service.getById(d.id);
      if (alive.current) setRenaming(read);
    } catch (e) {
      if (alive.current) showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
    } finally {
      setBusy(null);
    }
  }

  function remove(d: DashboardSummary) {
    ask({
      title: t("deleteTitle"),
      message: t("deleteBody", { name: d.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        setBusy({ id: d.id, what: "delete" });
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await service.remove(d.id);
          showLoadingSuccess(toastId, t("deleted"));
          setReload((n) => n + 1);
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("deleteFailed"));
        } finally {
          setBusy(null);
        }
      },
    });
  }

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 space-y-4">
      <div className="relative min-w-48 max-w-md">
        <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          value={search}
          maxLength={NAME_MAX}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("search")}
          aria-label={t("search")}
          className="w-full ps-9 pe-3 py-2 rounded-md border border-border bg-background text-sm text-foreground"
        />
      </div>

      <div className="bg-card shadow-xs rounded-xl border border-border overflow-hidden">
        <header className="px-4 xs:px-7 py-5 border-b border-border flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-semibold text-xl text-card-foreground">{t("title")}</h1>
          <div className="flex flex-wrap gap-2">
            {(isAdmin || permissions["datasets:read"] || permissions["datasets:update"]) && (
              <Link
                href="/visualisation/datasets"
                className="inline-flex items-center gap-2 border border-border bg-background hover:bg-accent text-foreground px-4 py-2 rounded cursor-pointer"
              >
                <Database className="h-4 w-4" aria-hidden="true" />
                {t("datasets")}
              </Link>
            )}
            <button
              type="button"
              onClick={() => setPicking(true)}
              className="inline-flex items-center gap-2 border border-border bg-background hover:bg-accent text-foreground px-4 py-2 rounded cursor-pointer"
            >
              <WandSparkles className="h-4 w-4" aria-hidden="true" />
              {t("readyMade")}
            </button>
            <PermissionGate permission="dashboards:update">
              <button
                type="button"
                onClick={() => setCreating(true)}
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
                <p role="alert" className="text-destructive">{t("loadFailed")}</p>
                <button
                  type="button"
                  onClick={() => setReload((n) => n + 1)}
                  className="cursor-pointer px-3 py-1.5 rounded-md border border-border bg-background text-foreground hover:bg-accent"
                >
                  {tc("retry")}
                </button>
              </div>
            ) : rows.length === 0 ? (
              <div className="py-10 px-4 flex flex-col items-center gap-3 text-center">
                <ChartColumn className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <p className="max-w-md text-sm text-muted-foreground">{query ? t("emptyFiltered") : t("empty")}</p>
              </div>
            ) : (
              <table className="table-auto w-full">
                <thead className="text-xs font-semibold uppercase text-muted-foreground bg-muted">
                  <tr>
                    {(["name", "description", "charts", "updated"] as const).map((c) => (
                      <th key={c} className="p-2 whitespace-nowrap text-start">
                        {t(`columns.${c}`)}
                      </th>
                    ))}
                    <th className="p-2 whitespace-nowrap text-start">{tc("actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((d) => (
                    <tr key={d.id} className="hover:bg-accent hover:text-accent-foreground">
                      <td className="p-2 max-w-64">
                        <Link href={`/visualisation/${d.id}`} className="font-medium text-foreground hover:underline break-words">
                          <bdi>{d.name}</bdi>
                        </Link>
                        {(d.created_by_me || d.shared_with_me) && (
                          <span className="block text-xs text-muted-foreground">
                            {d.created_by_me ? t(d.visibility === "private" ? "minePrivate" : "mine") : t("shared")}
                          </span>
                        )}
                      </td>
                      <td className="p-2 max-w-80 text-muted-foreground">
                        <span className="line-clamp-2 break-words">{d.description ? <bdi>{d.description}</bdi> : t("noDescription")}</span>
                      </td>
                      <td className="p-2 whitespace-nowrap">{d.widget_count}</td>
                      <td className="p-2 whitespace-nowrap text-muted-foreground">
                        {new Date(d.updated_at).toLocaleString(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" })}
                      </td>
                      <td className="p-2 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          <Link
                            href={`/visualisation/${d.id}`}
                            title={t("open", { name: d.name })}
                            aria-label={t("open", { name: d.name })}
                            className={iconLink}
                          >
                            <FolderOpen className="h-5 w-5" aria-hidden="true" />
                          </Link>
                          {d.can_edit && (
                            <button
                              type="button"
                              title={t("rename", { name: d.name })}
                              aria-label={t("rename", { name: d.name })}
                              disabled={busy !== null}
                              aria-busy={busy?.id === d.id && busy.what === "rename"}
                              onClick={() => void startRename(d)}
                              className={iconLink}
                            >
                              {busy?.id === d.id && busy.what === "rename" ? (
                                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Pencil className="h-5 w-5" aria-hidden="true" />
                              )}
                            </button>
                          )}
                          {d.can_delete && (
                            <button
                              type="button"
                              title={t("delete", { name: d.name })}
                              aria-label={t("delete", { name: d.name })}
                              disabled={busy !== null}
                              aria-busy={busy?.id === d.id && busy.what === "delete"}
                              onClick={() => remove(d)}
                              className={`${iconLink} hover:text-destructive`}
                            >
                              {busy?.id === d.id && busy.what === "delete" ? (
                                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Trash2 className="h-5 w-5" aria-hidden="true" />
                              )}
                            </button>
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

      {picking && <ReadyMadeDialog onClose={() => setPicking(false)} />}
      {creating && (
        <DashboardDialog
          title={td("newTitle")}
          submit={tc("create")}
          submitting={td("creating")}
          onClose={() => setCreating(false)}
          onSubmit={async (name, description) => {
            const created = await service.create({ name, description });
            router.push(`/visualisation/${created.id}`);
          }}
        />
      )}
      {renaming && (
        <DashboardDialog
          title={td("renameTitle")}
          submit={tc("save")}
          submitting={tc("saving")}
          name={renaming.name}
          description={renaming.description ?? ""}
          onClose={() => setRenaming(null)}
          onSubmit={async (name, description) => {
            await service.update(renaming.id, { name, description }, renaming.etag);
            showSuccessToast(t("renamed"));
            setRenaming(null);
            setReload((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
