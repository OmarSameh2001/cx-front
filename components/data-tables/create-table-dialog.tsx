"use client";

import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { AccessEditor } from "@/components/data-tables/access-editor";
import { ColumnsEditor, newColumn } from "@/components/data-tables/columns-editor";
import { inputCls, plainButton, primaryButton } from "@/components/data-tables/styles";
import { useDesignLists } from "@/components/data-tables/use-design-lists";
import { LoadingLabel } from "@/components/loading/loading-label";
import { useDialog } from "@/components/workflow/list/use-dialog";
import { DataTableService } from "@/services/data-table/data-tables";
import { designProblem, plainColumn, type Design } from "@/utils/data-tables/data-tables";

const service = new DataTableService();

/** A new table's name, columns and access, then the table is opened. */
export function CreateTableDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("dataTables");
  const tc = useTranslations("common");
  const router = useRouter();
  const { lists, failed, reload } = useDesignLists();
  const [design, setDesign] = useState<Design>({ name: "", description: "", columns: [newColumn()], access: { read: [], write: [] } });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  useDialog(box, onClose, !busy);

  const change = (part: Partial<Design>) => {
    setDesign((d) => ({ ...d, ...part }));
    setError(null);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const problem = designProblem(design);
    if (problem) return setError(t(`problems.${problem}`));
    setBusy(true);
    try {
      const created = await service.create({
        name: design.name.trim(),
        description: design.description.trim() || null,
        definition: { schema: "table/1.0", columns: design.columns.map(plainColumn), access: design.access },
      });
      router.push(`/data/${created.id}`);
      // stays busy: the page is going away
    } catch (err) {
      setError(err instanceof Error ? err.message : t("create.failed"));
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-3">
      <form
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-table-title"
        noValidate
        onSubmit={(e) => void submit(e)}
        className="flex max-h-full w-full max-w-3xl flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg sm:p-6"
      >
        <h2 id="new-table-title" className="text-lg font-semibold text-foreground">{t("create.title")}</h2>
        <label className="flex flex-col gap-1 text-sm text-foreground">
          {t("design.name")}
          <input autoFocus dir="auto" value={design.name} maxLength={120} disabled={busy} onChange={(e) => change({ name: e.target.value })} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm text-foreground">
          {t("design.description")}
          <textarea dir="auto" rows={2} maxLength={2000} value={design.description} disabled={busy} onChange={(e) => change({ description: e.target.value })} className={`${inputCls} resize-y`} />
        </label>
        {lists ? (
          <>
            <ColumnsEditor columns={design.columns} tables={lists.tables} disabled={busy} onChange={(columns) => change({ columns })} />
            <AccessEditor access={design.access} roles={lists.roles} disabled={busy} onChange={(access) => change({ access })} />
          </>
        ) : failed ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-destructive">{t("design.listsFailed")}</p>
            <button type="button" onClick={() => void reload()} className={plainButton}>{tc("retry")}</button>
          </div>
        ) : (
          <LoadingLabel label={tc("loading")} />
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={plainButton}>{tc("cancel")}</button>
          <button type="submit" disabled={busy || !lists} className={primaryButton}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? t("create.creating") : t("create.submit")}
          </button>
        </div>
      </form>
    </div>
  );
}
