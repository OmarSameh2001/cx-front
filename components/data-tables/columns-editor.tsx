"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { iconButton, inputCls, plainButton } from "@/components/data-tables/styles";
import { COLUMN_TYPES, type Column, type ColumnType, type TableSummary } from "@/dto/data-table/data-table";

// as many as the API takes
const MAX_COLUMNS = 100;

export const newColumn = (): Column => ({ key: "", label: "", type: "text", required: false });

/** A table's columns, one group each. `ownId`: the table itself, which may be
 * linked to once it exists. */
export function ColumnsEditor({ columns, tables, ownId, disabled, onChange }: {
  columns: Column[];
  tables: TableSummary[];
  ownId?: number;
  disabled: boolean;
  onChange: (columns: Column[]) => void;
}) {
  const t = useTranslations("dataTables.columns");
  const tt = useTranslations("dataTables.types");
  // a row's identity while its key is typed
  const [ids, setIds] = useState(() => columns.map((_, i) => i));
  const [next, setNext] = useState(columns.length);
  // replaced from outside (a reload): number the rows again
  if (ids.length !== columns.length) {
    setIds(columns.map((_, i) => next + i));
    setNext(next + columns.length);
  }

  const change = (at: number, part: Partial<Column>) =>
    onChange(columns.map((c, i) => (i === at ? { ...c, ...part } : c)));

  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-1 text-sm font-semibold text-foreground">{t("heading")}</legend>
      <p id="columns-key-hint" className="text-xs text-muted-foreground">{t("keyHint")}</p>
      {columns.map((column, i) => (
        <fieldset key={ids[i] ?? `new-${i}`} className="flex min-w-0 flex-wrap items-end gap-2 rounded-md border border-border p-3">
          <legend className="px-1 text-xs text-muted-foreground">{t("group", { number: i + 1 })}</legend>
          <label className="flex min-w-0 flex-1 basis-36 flex-col gap-1 text-xs text-muted-foreground">
            {t("key")}
            <input
              dir="ltr"
              value={column.key}
              maxLength={40}
              disabled={disabled}
              aria-describedby="columns-key-hint"
              onChange={(e) => change(i, { key: e.target.value })}
              className={inputCls}
            />
          </label>
          <label className="flex min-w-0 flex-1 basis-36 flex-col gap-1 text-xs text-muted-foreground">
            {t("label")}
            <input dir="auto" value={column.label} maxLength={120} disabled={disabled} onChange={(e) => change(i, { label: e.target.value })} className={inputCls} />
          </label>
          <label className="flex min-w-0 basis-36 flex-col gap-1 text-xs text-muted-foreground">
            {t("type")}
            <select
              value={column.type}
              disabled={disabled}
              onChange={(e) => change(i, { type: e.target.value as ColumnType, table_id: undefined })}
              className={inputCls}
            >
              {COLUMN_TYPES.map((type) => <option key={type} value={type}>{tt(type)}</option>)}
            </select>
          </label>
          {column.type === "link" && (
            <label className="flex min-w-0 basis-44 flex-col gap-1 text-xs text-muted-foreground">
              {t("target")}
              <select
                value={column.table_id ?? ""}
                disabled={disabled}
                onChange={(e) => change(i, { table_id: e.target.value ? Number(e.target.value) : undefined })}
                className={inputCls}
              >
                <option value="">{t("chooseTarget")}</option>
                {tables.map((table) => (
                  <option key={table.id} value={table.id}>
                    {table.id === ownId ? t("self", { name: table.name }) : table.name}
                  </option>
                ))}
                {column.table_id && !tables.some((x) => x.id === column.table_id) && (
                  <option value={column.table_id}>{t("unknownTarget", { id: column.table_id })}</option>
                )}
              </select>
            </label>
          )}
          <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={column.required}
              disabled={disabled}
              onChange={(e) => change(i, { required: e.target.checked })}
              className="h-4 w-4 accent-primary"
            />
            {t("required")}
          </label>
          <button
            type="button"
            disabled={disabled || columns.length === 1}
            onClick={() => {
              setIds(ids.filter((_, x) => x !== i));
              onChange(columns.filter((_, x) => x !== i));
            }}
            aria-label={t("remove", { number: i + 1 })}
            title={t("remove", { number: i + 1 })}
            className={`${iconButton} ms-auto hover:text-destructive`}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={disabled || columns.length >= MAX_COLUMNS}
        onClick={() => {
          setIds([...ids, next]);
          setNext(next + 1);
          onChange([...columns, newColumn()]);
        }}
        className={`${plainButton} self-start`}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        {t("add")}
      </button>
    </fieldset>
  );
}
