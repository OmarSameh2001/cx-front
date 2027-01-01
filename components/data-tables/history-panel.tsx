"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { plainButton } from "@/components/data-tables/styles";
import { LoadingLabel } from "@/components/loading/loading-label";
import CustomPagination from "@/components/table/parts/pagination";
import type { TableDefinition, VersionRead } from "@/dto/data-table/data-table";
import { formatLocale } from "@/i18n/dynamic";
import { DataTableService } from "@/services/data-table/data-tables";
import { columnName, plainColumn, sameAccess } from "@/utils/data-tables/data-tables";

const service = new DataTableService();

/** What the table's definition was, the newest first. `etag`: read again when it moves. */
export function HistoryPanel({ tableId, etag }: { tableId: number; etag: string }) {
  const t = useTranslations("dataTables.history");
  const tt = useTranslations("dataTables.types");
  const tc = useTranslations("common");
  const locale = formatLocale(useLocale());
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [reload, setReload] = useState(0);
  const requestKey = `${etag}|${page}|${perPage}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; items: VersionRead[]; total: number; failed: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const key = requestKey;
    service
      // one more than shown: what the oldest of them is compared with
      .versions(tableId, { limit: Math.min(perPage + 1, 100), offset: (page - 1) * perPage })
      .then((res) => !cancelled && setLoaded({ key, items: res.items, total: res.total, failed: false }))
      .catch(() => !cancelled && setLoaded({ key, items: [], total: 0, failed: true }));
    return () => {
      cancelled = true;
    };
  }, [requestKey, tableId, page, perPage]);

  if (loaded?.key !== requestKey) return <LoadingLabel label={tc("loading")} />;
  if (loaded.failed) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-destructive">{t("loadFailed")}</p>
        <button type="button" onClick={() => setReload((n) => n + 1)} className={plainButton}>{tc("retry")}</button>
      </div>
    );
  }

  const changes = (now: TableDefinition, before: TableDefinition | undefined) => {
    if (!before) return [];
    const was = new Map(before.columns.map((c) => [c.key, plainColumn(c)]));
    const is = new Map(now.columns.map((c) => [c.key, plainColumn(c)]));
    const added = [...is.keys()].filter((k) => !was.has(k));
    const removed = [...was.keys()].filter((k) => !is.has(k));
    const changed = [...is.keys()].filter((k) => was.has(k) && JSON.stringify(is.get(k)) !== JSON.stringify(was.get(k)));
    return [
      added.length ? t("added", { keys: added.join(", ") }) : null,
      removed.length ? t("removed", { keys: removed.join(", ") }) : null,
      changed.length ? t("changed", { keys: changed.join(", ") }) : null,
      sameAccess(now.access, before.access) ? null : t("accessChanged"),
    ].filter((line): line is string => line !== null);
  };

  const totalPages = Math.max(1, Math.ceil(loaded.total / perPage));
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <ol className="divide-y divide-border">
        {loaded.items.slice(0, perPage).map((version, i) => {
          const lines = changes(version.definition, loaded.items[i + 1]?.definition);
          return (
            <li key={version.number} className="flex flex-col gap-1 px-4 py-3">
              <p className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-semibold text-foreground">{t("version", { number: version.number })}</span>
                <span className="text-xs text-muted-foreground">
                  {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(version.created_at))}
                </span>
                <span className="text-xs text-muted-foreground">
                  {version.changed_by === null ? t("byUnknown") : version.changed_by === user?.id ? t("byYou") : version.changed_by_name
                    ? t("byName", { name: version.changed_by_name })
                    : t("by", { id: version.changed_by })}
                </span>
              </p>
              {lines.map((line) => <p key={line} className="break-words text-sm text-foreground">{line}</p>)}
              <details>
                <summary className="cursor-pointer rounded-md text-sm text-muted-foreground hover:text-foreground">
                  {t("columns", { count: version.definition.columns.length })}
                </summary>
                <ul className="mt-1 flex flex-col gap-1 text-sm text-foreground">
                  {version.definition.columns.map((c) => (
                    <li key={c.key} className="break-words">
                      <bdi>{columnName(c)}</bdi> (<bdi dir="ltr">{c.key}</bdi>) · {tt(c.type)}
                      {c.required ? ` · ${t("required")}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ol>
      <CustomPagination
        currentPage={page}
        setCurrentPage={setPage}
        totalPages={totalPages}
        hasNextPage={page < totalPages}
        itemsPerPage={perPage}
        setItemsPerPage={setPerPage}
      />
    </div>
  );
}
