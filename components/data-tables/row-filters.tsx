"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { CellInput } from "@/components/data-tables/cell-input";
import { inputCls, plainButton } from "@/components/data-tables/styles";
import type { Target } from "@/components/data-tables/use-targets";
import { FILTER_OPS, type Column, type FilterOp, type TableRead } from "@/dto/data-table/data-table";
import { formatLocale } from "@/i18n/dynamic";
import { columnName, shownValue, valueOf } from "@/utils/data-tables/data-tables";

// as many as the API takes
const MAX_FILTERS = 20;

export interface Filter {
  column: string;
  op: FilterOp;
  // as the API takes it
  value: string;
  // a link's row, by name
  text: string | null;
}

/** Those the table's columns still take: a design change can leave one behind. */
export const usable = (filters: Filter[], columns: Column[]): Filter[] =>
  filters.filter((f) => columns.some((c) => c.key === f.column && (FILTER_OPS[c.type] as readonly string[]).includes(f.op)));

export const asParam = (f: Filter): string => `${f.column}:${f.op}:${f.value}`;

export function RowFilters({ table, targets, filters, onChange }: {
  table: TableRead;
  targets: Record<number, Target>;
  filters: Filter[];
  onChange: (filters: Filter[]) => void;
}) {
  const t = useTranslations("dataTables.filters");
  const tv = useTranslations("dataTables.cell");
  const locale = formatLocale(useLocale());
  const columns = table.definition.columns;
  const [key, setKey] = useState("");
  const [op, setOp] = useState<FilterOp>("eq");
  const [value, setValue] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const column = columns.find((c) => c.key === key) ?? columns[0];
  const ops: readonly FilterOp[] = FILTER_OPS[column.type];
  const chosen = ops.includes(op) ? op : ops[0];
  // "empty" takes yes or no; a link whose table is hidden, the id itself
  const input: Column = chosen === "empty"
    ? { ...column, type: "boolean" }
    : column.type === "link" && targets[column.table_id ?? 0] === "hidden" ? { ...column, type: "number" } : column;

  const clear = () => {
    setValue("");
    setText(null);
    setError(false);
  };

  function add(e: React.FormEvent) {
    e.preventDefault();
    const typed = chosen === "empty" ? value !== "false" : valueOf(input.type, value);
    if (typed === null || typed === undefined) return setError(true);
    onChange([...filters, { column: column.key, op: chosen, value: String(typed), text }]);
    clear();
  }

  const said = (f: Filter) => {
    const of = columns.find((c) => c.key === f.column)!;
    const name = columnName(of);
    if (f.op === "empty") return `${name} ${t(f.value === "true" ? "isEmpty" : "isNotEmpty")}`;
    const shown = of.type === "boolean" ? tv(f.value === "true" ? "yes" : "no")
      : of.type === "link" ? (f.text ?? `#${f.value}`)
      : shownValue(of.type, f.value, locale);
    return `${name} ${t(`ops.${f.op}`)} ${shown}`;
  };

  return (
    <div className="flex flex-col gap-2">
      <form noValidate onSubmit={add} aria-label={t("title")} className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 basis-36 flex-col gap-1 text-xs text-muted-foreground">
          {t("column")}
          <select value={column.key} onChange={(e) => { setKey(e.target.value); clear(); }} className={inputCls}>
            {columns.map((c) => <option key={c.key} value={c.key}>{columnName(c)}</option>)}
          </select>
        </label>
        <label className="flex min-w-0 basis-36 flex-col gap-1 text-xs text-muted-foreground">
          {t("op")}
          <select value={chosen} onChange={(e) => { setOp(e.target.value as FilterOp); clear(); }} className={inputCls}>
            {ops.map((o) => <option key={o} value={o}>{t(`ops.${o}`)}</option>)}
          </select>
        </label>
        <div className="flex min-w-0 flex-1 basis-44 flex-col gap-1">
          <label htmlFor="filter-value" className="text-xs text-muted-foreground">{t("value")}</label>
          <CellInput
            column={input}
            id="filter-value"
            label={t("value")}
            value={value}
            onChange={(v) => { setValue(v); setError(false); }}
            target={column.table_id ? targets[column.table_id] : undefined}
            linkText={text}
            onLinkText={setText}
            invalid={error}
            single
          />
        </div>
        <button type="submit" disabled={filters.length >= MAX_FILTERS} className={plainButton}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t("add")}
        </button>
      </form>
      {error && <p role="alert" className="text-xs text-destructive">{t("valueNeeded")}</p>}
      {filters.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={t("applied")}>
          {filters.map((f, i) => (
            <li key={`${asParam(f)}#${i}`} className="inline-flex min-w-0 items-center gap-1 rounded-md border border-border bg-muted ps-2 text-xs text-foreground">
              <bdi className="break-all">{said(f)}</bdi>
              <button
                type="button"
                onClick={() => onChange(filters.filter((_, x) => x !== i))}
                aria-label={t("remove", { filter: said(f) })}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-destructive"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => onChange([])} className="rounded-md px-2 py-1 text-xs text-muted-foreground underline hover:bg-accent hover:text-foreground">
              {t("clear")}
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
