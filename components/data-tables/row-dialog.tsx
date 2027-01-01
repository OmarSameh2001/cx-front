"use client";

import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { CellInput } from "@/components/data-tables/cell-input";
import { plainButton, primaryButton } from "@/components/data-tables/styles";
import type { Target } from "@/components/data-tables/use-targets";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { CellValue, RowRead, TableRead } from "@/dto/data-table/data-table";
import { DataTableService } from "@/services/data-table/data-tables";
import { columnName, inputOf, valueOf } from "@/utils/data-tables/data-tables";
import { showSuccessToast } from "@/utils/toaster/toaster";

const service = new DataTableService();

/** Adds a row, or changes one: only the columns that were touched are sent. */
export function RowDialog({ table, row, targets, onClose, onSaved }: {
  table: TableRead;
  row: RowRead | null;
  targets: Record<number, Target>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("dataTables.rows");
  const tc = useTranslations("common");
  const columns = table.definition.columns;
  const [initial] = useState(() => Object.fromEntries(columns.map((c) => [c.key, inputOf(c.type, row?.data[c.key])])));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [texts, setTexts] = useState<Record<string, string | null>>(() => ({ ...row?.labels }));
  const [error, setError] = useState<{ key: string | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  useDialog(box, onClose, !busy);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const data: Record<string, CellValue | null> = {};
    for (const column of columns) {
      const name = columnName(column);
      // a half-typed date reads as empty, which would empty the column
      const input = box.current?.querySelector<HTMLInputElement>(`#row-col-${column.key}`);
      const value = input?.validity?.badInput ? undefined : valueOf(column.type, values[column.key]);
      if (value === undefined) return setError({ key: column.key, text: t("invalid", { column: name }) });
      if (value === null && column.required) return setError({ key: column.key, text: t("required", { column: name }) });
      if (row ? values[column.key] !== initial[column.key] || input?.validity?.badInput : value !== null) data[column.key] = value;
    }
    setBusy(true);
    setError(null);
    try {
      if (row) await service.changeRow(table.id, row.id, data);
      else await service.addRow(table.id, data as Record<string, CellValue>);
      showSuccessToast(t(row ? "saved" : "added"));
      onSaved();
      onClose();
    } catch (err) {
      setError({ key: null, text: err instanceof Error ? err.message : t("saveFailed") });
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
        aria-labelledby="row-dialog-title"
        noValidate
        onSubmit={(e) => void submit(e)}
        className="flex max-h-full w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg sm:p-6"
      >
        <h2 id="row-dialog-title" className="text-lg font-semibold text-foreground">
          {row ? t("editTitle", { id: row.id }) : t("addTitle")}
        </h2>
        {columns.map((column) => (
          <div key={column.key} className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`row-col-${column.key}`} className="text-sm text-foreground">
              <bdi>{columnName(column)}</bdi>
              {column.required && <span className="text-destructive" aria-hidden="true"> *</span>}
            </label>
            <CellInput
              column={column}
              id={`row-col-${column.key}`}
              label={columnName(column)}
              value={values[column.key]}
              onChange={(value) => { setValues((v) => ({ ...v, [column.key]: value })); setError(null); }}
              target={column.table_id ? targets[column.table_id] : undefined}
              linkText={texts[column.key] ?? null}
              onLinkText={(text) => setTexts((all) => ({ ...all, [column.key]: text }))}
              disabled={busy}
              invalid={error?.key === column.key}
            />
          </div>
        ))}
        {error && <p role="alert" className="text-sm text-destructive">{error.text}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={plainButton}>{tc("cancel")}</button>
          <button type="submit" disabled={busy} className={primaryButton}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? tc("saving") : tc("save")}
          </button>
        </div>
      </form>
    </div>
  );
}
