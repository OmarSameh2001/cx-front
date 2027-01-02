"use client";

import { useTranslations } from "next-intl";

import type { QueryResult, ResultColumn, ResultRow } from "@/dto/visualisation/dashboard";
import { valueText } from "@/utils/visualisation/format";
import { useWriting } from "../texts";

// a longer list is read in the chart's own table, which the caption says
const MOST = 50;

/** A drawn chart's values for screen readers (T4.7.8): the drawing is one picture to them. */
export function ValuesForReaders({
  columns, rows, labels, name, columnName,
}: {
  columns: ResultColumn[];
  rows: ResultRow[];
  labels: QueryResult["labels"];
  name: string;
  columnName: (column: ResultColumn) => string;
}) {
  const t = useTranslations("visualisation.chart");
  const writing = useWriting();
  return (
    <div className="sr-only print:hidden">
      <table>
        <caption>
          {rows.length > MOST ? t("valuesFirst", { name, shown: MOST, total: rows.length }) : t("values", { name })}
        </caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col">{columnName(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, MOST).map((row, i) => (
            <tr key={i}>
              {columns.map((c, j) => {
                const text = valueText(row[c.key], c, labels[c.key], writing);
                return j === 0 && c.kind === "dimension" ? <th key={c.key} scope="row">{text}</th> : <td key={c.key}>{text}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
