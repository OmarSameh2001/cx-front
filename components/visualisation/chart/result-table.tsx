"use client";

import { useState } from "react";
import { ListTree } from "lucide-react";
import { useTranslations } from "next-intl";

import type { Mark, QueryResult, ResultColumn, ResultRow } from "@/dto/visualisation/dashboard";
import { valueText } from "@/utils/visualisation/format";
import { useWriting } from "../texts";

// thousands of rows at once would freeze the page
const STEP = 200;

/** An answer as a table: a chart's own type, or the other way to read any chart. */
export function ResultTable({
  columns, rows, labels, name, columnName, onMark,
}: {
  columns: ResultColumn[];
  rows: ResultRow[];
  labels: QueryResult["labels"];
  name: string;
  columnName: (column: ResultColumn) => string;
  // asks what is behind a row
  onMark?: (mark: Mark) => void;
}) {
  const t = useTranslations("visualisation.chart");
  const writing = useWriting();
  const [shown, setShown] = useState(STEP);
  const dimensions = columns.filter((c) => c.kind === "dimension");
  return (
    // focusable: the keyboard scrolls it
    <div role="region" aria-label={name} tabIndex={0} className="h-full min-h-0 overflow-auto rounded-md border border-border">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-muted text-xs font-semibold text-muted-foreground">
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`p-2 ${c.kind === "measure" ? "text-end" : "text-start"}`}>
                <bdi>{columnName(c)}</bdi>
              </th>
            ))}
            {onMark && <th scope="col" className="p-2 print:hidden"><span className="sr-only">{t("recordsHead")}</span></th>}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, shown).map((row, i) => (
            <tr key={i} className="border-t border-border hover:bg-accent">
              {columns.map((c) => (
                <td key={c.key} className={`p-2 break-words ${c.kind === "measure" ? "text-end tabular-nums" : "text-start"}`}>
                  <bdi>{valueText(row[c.key], c, labels[c.key], writing)}</bdi>
                </td>
              ))}
              {onMark && (
                <td className="w-10 p-1 text-end print:hidden">
                  <button
                    type="button"
                    onClick={() => onMark(dimensions.map((c) => ({ field: c.key, value: row[c.key] ?? null })))}
                    aria-label={t("records", { name: dimensions.map((c) => valueText(row[c.key], c, labels[c.key], writing)).join(" · ") || name })}
                    title={t("recordsHead")}
                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
                  >
                    <ListTree className="h-4 w-4" aria-hidden="true" />
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > shown && (
        <button
          type="button"
          onClick={() => setShown((n) => n + STEP)}
          className="w-full cursor-pointer border-t border-border p-2 text-sm text-foreground hover:bg-accent"
        >
          {t("moreRows", { shown, total: rows.length })}
        </button>
      )}
    </div>
  );
}
