"use client";

// A table's rows (T4.3.2, T4.3.3): filtered, sorted and paged by the API. Add,
// change and delete show only to who may write.

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { RowDialog } from "@/components/data-tables/row-dialog";
import { asParam, RowFilters, usable, type Filter } from "@/components/data-tables/row-filters";
import { iconButton, plainButton, primaryButton } from "@/components/data-tables/styles";
import { useTargets } from "@/components/data-tables/use-targets";
import { LoadingLabel } from "@/components/loading/loading-label";
import CustomPagination from "@/components/table/parts/pagination";
import type { Column, RowRead, TableRead } from "@/dto/data-table/data-table";
import { formatLocale } from "@/i18n/dynamic";
import { DataTableService } from "@/services/data-table/data-tables";
import { columnName, shownValue } from "@/utils/data-tables/data-tables";
import { showConfirmToast, showLoadingError, showLoadingSuccess, showLoadingToast } from "@/utils/toaster/toaster";

const service = new DataTableService();

// `version`: moved by an import, so the rows are read again
export function RowsPanel({ table, version }: { table: TableRead; version: number }) {
  const t = useTranslations("dataTables.rows");
  const tv = useTranslations("dataTables.cell");
  const tc = useTranslations("common");
  const locale = formatLocale(useLocale());
  const columns = table.definition.columns;
  const targets = useTargets(table);
  const [filters, setFilters] = useState<Filter[]>([]);
  const [sort, setSort] = useState<{ by: string; order: "asc" | "desc" }>({ by: "id", order: "asc" });
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(20);
  const [reload, setReload] = useState(0);
  // the row in the dialog; null: a new one
  const [editing, setEditing] = useState<{ row: RowRead | null } | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);

  const applied = usable(filters, columns);
  const by = sort.by === "id" || columns.some((c) => c.key === sort.by) ? sort.by : "id";
  const params = applied.map(asParam);
  const requestKey = JSON.stringify([params, by, sort.order, page, perPage, reload, version, table.etag]);
  const [loaded, setLoaded] = useState<{ key: string; items: RowRead[]; total: number; failed: string | null } | null>(null);
  const loading = loaded?.key !== requestKey;

  useEffect(() => {
    let cancelled = false;
    const key = requestKey;
    const [filter, sortBy, order, at, size] = JSON.parse(key) as [string[], string, "asc" | "desc", number, number];
    service
      .rows(table.id, { filter, sort: sortBy, order, limit: size, offset: (at - 1) * size, expand: true })
      .then((res) => {
        if (cancelled) return;
        // the last row of the last page was deleted
        if (res.items.length === 0 && res.total > 0 && at > 1) setPage(Math.ceil(res.total / size));
        else setLoaded({ key, items: res.items, total: res.total, failed: null });
      })
      .catch((e) => !cancelled && setLoaded({ key, items: [], total: 0, failed: e instanceof Error ? e.message : "" }));
    return () => {
      cancelled = true;
    };
  }, [requestKey, table.id]);

  const again = () => setReload((n) => n + 1);

  function remove(row: RowRead) {
    showConfirmToast({
      title: t("deleteTitle"),
      message: t("deleteBody", { id: row.id }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        setDeleting(row.id);
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await service.removeRow(table.id, row.id);
          showLoadingSuccess(toastId, t("deleted"));
          again();
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("deleteFailed"));
        } finally {
          setDeleting(null);
        }
      },
    });
  }

  function cell(row: RowRead, column: Column) {
    const value = row.data[column.key];
    if (value === undefined) return <span className="text-muted-foreground">—</span>;
    if (column.type === "boolean") return tv(value ? "yes" : "no");
    if (column.type === "link") {
      const readable = !!row.labels && column.key in row.labels;
      const name = readable ? row.labels![column.key] : null;
      return (
        <span title={readable ? undefined : t("idOnly")}>
          {name ? <><bdi>{name}</bdi> <span className="text-muted-foreground">#{String(value)}</span></> : `#${value}`}
          {!readable && <span className="sr-only"> {t("idOnly")}</span>}
        </span>
      );
    }
    const shown = shownValue(column.type, value, locale);
    return column.type === "text"
      ? <span dir="auto" className="block max-w-xs whitespace-pre-wrap break-words">{shown}</span>
      : shown;
  }

  const header = (key: string, name: string) => {
    const on = by === key;
    const Icon = !on ? ArrowUpDown : sort.order === "asc" ? ArrowUp : ArrowDown;
    return (
      <th key={key} scope="col" aria-sort={on ? (sort.order === "asc" ? "ascending" : "descending") : undefined} className="p-1 text-start whitespace-nowrap">
        <button
          type="button"
          onClick={() => {
            setSort({ by: key, order: on && sort.order === "asc" ? "desc" : "asc" });
            setPage(1);
          }}
          aria-label={t("sortBy", { column: name })}
          className="inline-flex items-center gap-1 rounded px-1 py-1 font-semibold hover:bg-accent hover:text-foreground"
        >
          <bdi>{name}</bdi>
          <Icon className="h-3 w-3" aria-hidden="true" />
        </button>
      </th>
    );
  };

  const totalPages = Math.max(1, Math.ceil((loaded?.total ?? 0) / perPage));

  return (
    <div className="flex flex-col gap-3">
      <RowFilters table={table} targets={targets} filters={applied} onChange={(next) => { setFilters(next); setPage(1); }} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-sm text-muted-foreground">
          {loaded && !loaded.failed ? t("total", { count: loaded.total }) : ""}
        </p>
        {table.can_write && (
          <button type="button" onClick={() => setEditing({ row: null })} className={primaryButton}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t("add")}
          </button>
        )}
      </div>
      {!loaded ? (
        <LoadingLabel label={tc("loading")} />
      ) : loaded.failed !== null ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-destructive">{loaded.failed || t("loadFailed")}</p>
          <button type="button" onClick={again} className={plainButton}>{tc("retry")}</button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card" aria-busy={loading}>
          {loading && <div className="px-3 py-2 text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></div>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-foreground">
              <thead className="bg-muted text-xs text-muted-foreground">
                <tr>
                  {header("id", t("id"))}
                  {columns.map((c) => header(c.key, columnName(c)))}
                  {table.can_write && <th scope="col" className="p-2 text-start">{tc("actions")}</th>}
                </tr>
              </thead>
              <tbody>
                {loaded.items.map((row) => (
                  <tr key={row.id} className="border-t border-border hover:bg-accent">
                    <td className="p-2 text-muted-foreground">{row.id}</td>
                    {columns.map((c) => <td key={c.key} className="p-2 align-top">{cell(row, c)}</td>)}
                    {table.can_write && (
                      <td className="p-2">
                        <div className="flex gap-1">
                          <button type="button" onClick={() => setEditing({ row })} aria-label={t("editRow", { id: row.id })} title={t("editRow", { id: row.id })} className={iconButton}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button type="button" onClick={() => remove(row)} disabled={deleting !== null} aria-label={t("deleteRow", { id: row.id })} title={t("deleteRow", { id: row.id })} className={`${iconButton} hover:text-destructive`}>
                            {deleting === row.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {loaded.items.length === 0 && !loading && (
            <p className="px-3 py-4 text-sm text-muted-foreground">{applied.length ? t("noneFiltered") : t("none")}</p>
          )}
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
      {editing && table.can_write && (
        <RowDialog table={table} row={editing.row} targets={targets} onClose={() => setEditing(null)} onSaved={again} />
      )}
    </div>
  );
}
