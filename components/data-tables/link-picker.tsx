"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { iconButton } from "@/components/data-tables/styles";
import type { Target } from "@/components/data-tables/use-targets";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { RowRead, TableRead } from "@/dto/data-table/data-table";
import { formatLocale } from "@/i18n/dynamic";
import { DataTableService } from "@/services/data-table/data-tables";
import { plainDigits } from "@/utils/form/digits";
import { shownValue } from "@/utils/data-tables/data-tables";

const service = new DataTableService();
const LIMIT = 20;

/** A linked row's name: its first text, as the API's labels do; else its first column. */
function useRowText(table: TableRead) {
  const locale = formatLocale(useLocale());
  const column = table.definition.columns.find((c) => c.type === "text") ?? table.definition.columns[0];
  return (row: RowRead): string => {
    const value = row.data[column.key];
    return value === undefined || column.type === "link" || column.type === "boolean" ? "" : shownValue(column.type, value, locale);
  };
}

interface Props {
  target: Target | undefined;
  value: number | null;
  // the linked row's text, when known
  text: string | null;
  label: string;
  id?: string;
  disabled?: boolean;
  onPick: (id: number, text: string | null) => void;
  onClear: () => void;
}

/** Picks a row of the table a column links to. One the person may not read
 * shows the id alone, and can only be emptied. */
export function LinkPicker({ target, value, text, label, id, disabled, onPick, onClear }: Props) {
  const t = useTranslations("dataTables.link");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const table = typeof target === "object" ? target : null;
  const shown = value === null ? t("choose") : text ? t("named", { name: text, id: value }) : `#${value}`;
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="relative min-w-0" onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        // only the list closes, not the dialog it is in
        e.stopPropagation();
        e.preventDefault();
        close();
      }}>
        <div className="flex items-center gap-1">
          <button
            ref={button}
            id={id}
            type="button"
            disabled={disabled || !table}
            aria-expanded={open}
            aria-label={`${label}: ${shown}`}
            onClick={() => setOpen((v) => !v)}
            className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-start text-sm text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span dir="auto" className={`min-w-0 break-words ${value === null ? "text-muted-foreground" : ""}`}>{shown}</span>
            <ChevronDown aria-hidden="true" className="ms-auto h-4 w-4 shrink-0 text-muted-foreground" />
          </button>
          {value !== null && !disabled && (
            <button type="button" onClick={onClear} aria-label={t("clear", { column: label })} title={t("clear", { column: label })} className={iconButton}>
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        {open && table && (
          <Rows table={table} value={value} onClose={close} onPick={(row, name) => { onPick(row, name); close(); }} />
        )}
      </div>
      {target === "hidden" && <p className="text-xs text-muted-foreground">{t("hidden")}</p>}
      {target === "failed" && <p className="text-xs text-destructive">{t("failed")}</p>}
    </div>
  );
}

function Rows({ table, value, onClose, onPick }: {
  table: TableRead;
  value: number | null;
  onClose: () => void;
  onPick: (id: number, text: string | null) => void;
}) {
  const t = useTranslations("dataTables.link");
  const textOf = useRowText(table);
  const [text, setText] = useState("");
  const [results, setResults] = useState<RowRead[] | "failed" | null>(null);
  const first = table.definition.columns.find((c) => c.type === "text")?.key;

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setResults(null);
      const typed = text.trim();
      const number = /^#?\d{1,9}$/.test(plainDigits(typed)) ? Number(plainDigits(typed).replace("#", "")) : null;
      try {
        const [page, byId] = await Promise.all([
          service.rows(table.id, {
            filter: typed && first ? [`${first}:contains:${typed}`] : [],
            sort: first ?? "id",
            limit: LIMIT,
          }),
          // an id can be typed too: a table may have no text to search
          number ? service.row(table.id, number).catch(() => null) : null,
        ]);
        const found = typed && !first ? [] : page.items;
        if (!cancelled) setResults(byId ? [byId, ...found.filter((r) => r.id !== byId.id)] : found);
      } catch {
        if (!cancelled) setResults("failed");
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [text, table.id, first]);

  const note = "px-3 py-2 text-muted-foreground";
  return (
    <>
      <div className="fixed inset-0 z-10" onClick={onClose} />
      {/* in the flow, so a dialog that scrolls isn't cut off */}
      <div className="relative z-20 mt-1 overflow-hidden rounded-md border border-border bg-card text-foreground shadow-lg">
        <div className="border-b border-border p-2">
          <input
            autoFocus
            type="search"
            value={text}
            aria-label={t("search")}
            placeholder={t("search")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
            className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground"
          />
        </div>
        <ul className="max-h-60 overflow-y-auto py-1 text-sm">
          {results === null ? (
            <li className={note}><LoadingLabel label={t("loading")} /></li>
          ) : results === "failed" ? (
            <li className="px-3 py-2 text-destructive">{t("failed")}</li>
          ) : results.length === 0 ? (
            <li className={note}>{t("none")}</li>
          ) : (
            results.map((row) => {
              const name = textOf(row);
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    dir="auto"
                    aria-current={row.id === value || undefined}
                    onClick={() => onPick(row.id, name || null)}
                    className="w-full break-words px-3 py-2 text-start hover:bg-accent aria-[current]:font-medium"
                  >
                    {name ? t("named", { name, id: row.id }) : `#${row.id}`}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </>
  );
}
