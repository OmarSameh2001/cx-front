"use client";

// One data table: its rows, its design and history (who manages tables), and
// import, export and deletion. What a person may not do isn't shown.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Download, Loader2, Trash2, Upload } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { DesignPanel } from "@/components/data-tables/design-panel";
import { HistoryPanel } from "@/components/data-tables/history-panel";
import { RowsPanel } from "@/components/data-tables/rows-panel";
import { plainButton } from "@/components/data-tables/styles";
import { useUsageConfirm } from "@/components/data-tables/usage-confirm";
import { ImportDialog } from "@/components/import/import-dialog";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { TableRead } from "@/dto/data-table/data-table";
import { DataTableService } from "@/services/data-table/data-tables";
import { HttpError } from "@/services/http";
import { columnName } from "@/utils/data-tables/data-tables";
import { saveBlob } from "@/utils/file/save-blob";
import {
  showConfirmToast, showErrorToast, showLoadingError, showLoadingSuccess, showLoadingToast,
} from "@/utils/toaster/toaster";

const service = new DataTableService();

const TABS = ["rows", "design", "history"] as const;
type Tab = (typeof TABS)[number];

export default function TableView({ id }: { id: number | null }) {
  const t = useTranslations("dataTables");
  const tc = useTranslations("common");
  const router = useRouter();
  const { permissions, isAdmin } = useAuth();
  const manages = isAdmin || !!permissions["data_tables:update"];
  const mayDelete = isAdmin || !!permissions["data_tables:delete"];
  const askUsage = useUsageConfirm();
  const [table, setTable] = useState<TableRead | null>(null);
  const [failed, setFailed] = useState<"missing" | "error" | null>(id === null ? "missing" : null);
  const [tab, setTab] = useState<Tab>("rows");
  // the design stays on the page once opened, with what was typed in it
  const [designed, setDesigned] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imports, setImports] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(() => {
    if (id === null) return;
    service
      .getById(id)
      .then((read) => { setTable(read); setFailed(null); })
      .catch((e) => setFailed(e instanceof HttpError && e.status === 404 ? "missing" : "error"));
  }, [id]);
  useEffect(() => load(), [load]);

  const back = (
    <Link href="/data" className="inline-flex items-center gap-1 self-start rounded-md px-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground">
      <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
      {t("view.back")}
    </Link>
  );

  if (!table) {
    return (
      <div className="flex min-h-screen min-w-0 flex-1 flex-col gap-3 p-4 sm:p-6">
        {back}
        {failed === "missing" ? (
          <p className="text-sm text-foreground">{t("view.notFound")}</p>
        ) : failed ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-destructive">{t("view.loadFailed")}</p>
            <button type="button" onClick={() => { setFailed(null); load(); }} className={plainButton}>{tc("retry")}</button>
          </div>
        ) : (
          <LoadingLabel label={tc("loading")} />
        )}
      </div>
    );
  }

  async function exportRows(of: TableRead) {
    setExporting(true);
    try {
      saveBlob(await service.exportRows(of.id), `data-table-${of.id}.xlsx`);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("view.exportFailed"));
    } finally {
      setExporting(false);
    }
  }

  async function remove(of: TableRead, confirm: boolean) {
    const toastId = showLoadingToast(tc("deleting"));
    setDeleting(true);
    try {
      await service.remove(of.id, confirm);
      showLoadingSuccess(toastId, t("delete.done"));
      router.push("/data");
      // stays busy: the page is going away
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : t("delete.failed"));
      setDeleting(false);
      if (e instanceof HttpError && e.code === "data_tables.used_by_workflows" && !confirm) {
        await askUsage(of.id, null, () => void remove(of, true));
      }
    }
  }

  const askDelete = (of: TableRead) =>
    showConfirmToast({
      title: t("delete.title"),
      message: t("delete.body", { name: of.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: () => void remove(of, false),
    });

  const tabs = TABS.filter((name) => name === "rows" || manages);
  const keyColumns = [
    { value: "id", label: t("import.keyId") },
    ...table.definition.columns.filter((c) => c.type !== "boolean").map((c) => ({ value: c.key, label: columnName(c) })),
  ];

  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 dir="auto" className="break-words text-xl font-semibold text-foreground">{table.name}</h1>
          {table.description && <p dir="auto" className="break-words text-sm text-muted-foreground">{table.description}</p>}
          {!table.can_write && <p className="text-xs text-muted-foreground">{t("view.readOnly")}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {table.can_write && (
            <button type="button" onClick={() => setImporting(true)} className={plainButton}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              {t("view.import")}
            </button>
          )}
          <button type="button" onClick={() => void exportRows(table)} disabled={exporting} className={plainButton}>
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
            {exporting ? t("view.exporting") : t("view.export")}
          </button>
          {mayDelete && (
            <button type="button" onClick={() => askDelete(table)} disabled={deleting} className={`${plainButton} text-destructive`}>
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
              {t("view.delete")}
            </button>
          )}
        </div>
      </div>

      {tabs.length > 1 && (
        <div className="flex flex-wrap gap-2 border-b border-border pb-2">
          {tabs.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={tab === name}
              onClick={() => { setTab(name); if (name === "design") setDesigned(true); }}
              className="rounded-md px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
            >
              {t(`tabs.${name}`)}
            </button>
          ))}
        </div>
      )}
      <div hidden={tab !== "rows"}><RowsPanel table={table} version={imports} /></div>
      {manages && designed && (
        <div hidden={tab !== "design"}><DesignPanel table={table} onSaved={setTable} /></div>
      )}
      {manages && tab === "history" && <HistoryPanel tableId={table.id} etag={table.etag} />}

      {importing && table.can_write && (
        <ImportDialog
          source={{
            name: `data-table-${table.id}`,
            title: t("import.title"),
            intro: t("import.intro"),
            template: () => service.template(table.id),
            upload: (file, opts) => service.importRows(table.id, file, opts),
            keyColumns,
          }}
          onClose={() => setImporting(false)}
          onImported={() => setImports((n) => n + 1)}
        />
      )}
    </div>
  );
}
