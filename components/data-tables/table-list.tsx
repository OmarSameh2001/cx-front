"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Database, Plus, Search } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { CreateTableDialog } from "@/components/data-tables/create-table-dialog";
import { plainButton, primaryButton, inputCls } from "@/components/data-tables/styles";
import { LoadingLabel } from "@/components/loading/loading-label";
import { PermissionGate } from "@/components/protection/authorization";
import CustomPagination from "@/components/table/parts/pagination";
import type { TableSummary } from "@/dto/data-table/data-table";
import { formatLocale } from "@/i18n/dynamic";
import { DataTableService } from "@/services/data-table/data-tables";

const service = new DataTableService();

// The tables the caller may read (T4.3.2): search, page, create.
export default function TableList() {
  const t = useTranslations("dataTables.list");
  const tc = useTranslations("common");
  const locale = formatLocale(useLocale());
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [reload, setReload] = useState(0);
  const [creating, setCreating] = useState(false);

  // search as the user types, without a request per key
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const requestKey = `${query}|${page}|${perPage}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; items: TableSummary[]; total: number; failed: boolean } | null>(null);
  const loading = loaded?.key !== requestKey;

  useEffect(() => {
    let cancelled = false;
    const key = requestKey;
    service
      .list({ q: query || undefined, limit: perPage, offset: (page - 1) * perPage })
      .then((res) => !cancelled && setLoaded({ key, items: res.items, total: res.total, failed: false }))
      .catch(() => !cancelled && setLoaded({ key, items: [], total: 0, failed: true }));
    return () => {
      cancelled = true;
    };
  }, [requestKey, query, page, perPage]);

  const rows = loaded?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((loaded?.total ?? 0) / perPage));

  return (
    <div className="flex-1 min-w-0 min-h-screen p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
        <PermissionGate permission="data_tables:update">
          <button type="button" onClick={() => setCreating(true)} className={primaryButton}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t("new")}
          </button>
        </PermissionGate>
      </div>
      <div className="relative max-w-md">
        <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          value={search}
          maxLength={120}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("search")}
          aria-label={t("search")}
          className={`${inputCls} ps-9`}
        />
      </div>

      {loading ? (
        <LoadingLabel label={tc("loading")} />
      ) : loaded?.failed ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-destructive">{t("loadFailed")}</p>
          <button type="button" onClick={() => setReload((n) => n + 1)} className={plainButton}>{tc("retry")}</button>
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{query ? t("emptyFiltered") : t("empty")}</p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <ul className="divide-y divide-border">
            {rows.map((table) => (
              <li key={table.id}>
                <Link href={`/data/${table.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-accent">
                  <Database className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1 basis-40">
                    <span dir="auto" className="block break-words text-sm font-medium text-foreground">{table.name}</span>
                    {table.description && (
                      <span dir="auto" className="block break-words text-xs text-muted-foreground">{table.description}</span>
                    )}
                  </span>
                  <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                    {table.can_write ? t("canWrite") : t("readOnly")}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t("updated", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(table.updated_at)) })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <CustomPagination
            currentPage={page}
            setCurrentPage={setPage}
            totalPages={totalPages}
            hasNextPage={page < totalPages}
            itemsPerPage={perPage}
            setItemsPerPage={setPerPage}
          />
        </div>
      )}
      {creating && <CreateTableDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
