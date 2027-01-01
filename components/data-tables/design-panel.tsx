"use client";

// A table's columns, access, name and description (T4.3.2). A save over
// someone else's is refused by the API: their table is read and the person
// chooses, so nothing typed is dropped without a word.

import { useEffect, useState } from "react";
import { Loader2, Save, TriangleAlert, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { AccessEditor } from "@/components/data-tables/access-editor";
import { ColumnsEditor } from "@/components/data-tables/columns-editor";
import { inputCls, plainButton, primaryButton } from "@/components/data-tables/styles";
import { useUsageConfirm } from "@/components/data-tables/usage-confirm";
import { useDesignLists } from "@/components/data-tables/use-design-lists";
import { LoadingLabel } from "@/components/loading/loading-label";
import { useLeaveGuard } from "@/components/workflow/canvas/use-leave-guard";
import type { TableRead, TableWrite } from "@/dto/data-table/data-table";
import { DataTableService } from "@/services/data-table/data-tables";
import { HttpError } from "@/services/http";
import {
  designOf, designProblem, mergeDesigns, plainColumn, replacedColumns, sameAccess, sameColumns, sameDesign, type Design,
} from "@/utils/data-tables/data-tables";
import { showLoadingError, showLoadingSuccess, showLoadingToast } from "@/utils/toaster/toaster";

const service = new DataTableService();

export function DesignPanel({ table, onSaved }: { table: TableRead; onSaved: (table: TableRead) => void }) {
  const t = useTranslations("dataTables");
  const tc = useTranslations("common");
  const askUsage = useUsageConfirm();
  const { lists, failed, reload } = useDesignLists();
  // as it was last read, and as it is on the page
  const [base, setBase] = useState(table);
  const [draft, setDraft] = useState<Design>(() => designOf(table));
  // what someone else saved since then
  const [theirs, setTheirs] = useState<TableRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const show = (read: TableRead) => {
    setBase(read);
    setDraft(designOf(read));
    setTheirs(null);
    setError(null);
  };

  const changed = !sameDesign(designOf(base), draft);
  useLeaveGuard(changed, () => show(base));
  useEffect(() => {
    if (!changed) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [changed]);

  const change = (part: Partial<Design>) => {
    setDraft((d) => ({ ...d, ...part }));
    setError(null);
  };

  async function send(sent: Design, from: TableRead, confirm: boolean) {
    const was = designOf(from);
    // only what changed: a name left alone can't overwrite anything
    const payload: TableWrite = {};
    if (sent.name.trim() !== was.name) payload.name = sent.name.trim();
    if (sent.description.trim() !== was.description.trim()) payload.description = sent.description.trim() || null;
    if (!sameColumns(sent.columns, was.columns) || !sameAccess(sent.access, was.access)) {
      payload.definition = { schema: "table/1.0", columns: sent.columns.map(plainColumn), access: sent.access };
    }
    const toastId = showLoadingToast(tc("saving"));
    setSaving(true);
    setError(null);
    try {
      const saved = await service.update(from.id, payload, from.etag, confirm);
      setBase(saved);
      // what was typed while a question was open stays
      setDraft((d) => (sameDesign(d, sent) ? designOf(saved) : d));
      onSaved(saved);
      showLoadingSuccess(toastId, t("design.saved"));
    } catch (e) {
      const code = e instanceof HttpError ? e.code : undefined;
      const message = e instanceof Error ? e.message : t("design.saveFailed");
      if (code === "data_tables.changed") {
        showLoadingError(toastId, message);
        try {
          setTheirs(await service.getById(from.id));
        } catch (readError) {
          setError(readError instanceof Error ? readError.message : message);
        }
      } else if (code === "data_tables.used_by_workflows" && !confirm) {
        showLoadingError(toastId, message);
        await askUsage(from.id, replacedColumns(was.columns, sent.columns), () => void send(sent, from, true));
      } else {
        showLoadingError(toastId, message);
        setError(message);
      }
    } finally {
      setSaving(false);
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !changed || theirs) return;
    const problem = designProblem(draft);
    if (problem) return setError(t(`problems.${problem}`));
    void send(draft, base, false);
  }

  function merge() {
    if (!theirs) return;
    setDraft(mergeDesigns(designOf(base), draft, designOf(theirs)));
    setBase(theirs);
    onSaved(theirs);
    setTheirs(null);
  }

  if (!lists) {
    return failed ? (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-destructive">{t("design.listsFailed")}</p>
        <button type="button" onClick={() => void reload()} className={plainButton}>{tc("retry")}</button>
      </div>
    ) : (
      <LoadingLabel label={tc("loading")} />
    );
  }

  return (
    <form noValidate onSubmit={save} className="flex flex-col gap-5">
      {theirs && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-3 text-sm text-foreground">
          <p className="flex items-start gap-2 font-medium">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {t("design.conflictTitle")}
          </p>
          <p>{t("design.conflictBody")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={merge} className={primaryButton}>{t("design.merge")}</button>
            <button type="button" onClick={() => { show(theirs); onSaved(theirs); }} className={plainButton}>{t("design.takeTheirs")}</button>
          </div>
        </div>
      )}
      <label className="flex max-w-xl flex-col gap-1 text-sm text-foreground">
        {t("design.name")}
        <input dir="auto" value={draft.name} maxLength={120} disabled={saving} onChange={(e) => change({ name: e.target.value })} className={inputCls} />
      </label>
      <label className="flex max-w-xl flex-col gap-1 text-sm text-foreground">
        {t("design.description")}
        <textarea dir="auto" rows={2} maxLength={2000} value={draft.description} disabled={saving} onChange={(e) => change({ description: e.target.value })} className={`${inputCls} resize-y`} />
      </label>
      <ColumnsEditor columns={draft.columns} tables={lists.tables} ownId={table.id} disabled={saving} onChange={(columns) => change({ columns })} />
      <AccessEditor access={draft.access} roles={lists.roles} disabled={saving} onChange={(access) => change({ access })} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={saving || !changed || !!theirs} className={primaryButton}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
          {saving ? tc("saving") : tc("save")}
        </button>
        {changed && !theirs && (
          <>
            <button type="button" onClick={() => show(base)} disabled={saving} className={plainButton}>
              <Undo2 className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
              {t("design.undo")}
            </button>
            <span role="status" className="text-sm text-muted-foreground">{t("design.unsaved")}</span>
          </>
        )}
      </div>
    </form>
  );
}
