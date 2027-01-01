"use client";

import { useCallback, useMemo } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import type { Chart, QueryResult, ResultColumn, SourceField } from "@/dto/visualisation/dashboard";
import { compactNumber, numberText } from "@/utils/visualisation/format";
import { plotOf, tableOf } from "@/utils/visualisation/plot";
import { useNames, useWriting } from "../texts";
import { ChartNotes } from "./chart-notes";
import { ResultTable } from "./result-table";
import { isShared } from "@/utils/visualisation/source";

function Loading() {
  const t = useTranslations("common");
  return (
    <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
      <LoadingLabel label={t("loading")} />
    </p>
  );
}

// echarts comes with it, and so only where a chart is drawn
const ChartDrawing = dynamic(() => import("./chart-drawing"), { ssr: false, loading: Loading });

const isDrawn = (chart: Chart): chart is Chart & { type: "bar" | "line" | "pie" } =>
  chart.type === "bar" || chart.type === "line" || chart.type === "pie";

/** A chart and the answer to its query: drawn, or as a table. */
export function ChartView({
  chart, result, fields, name, asTable = false,
}: {
  chart: Chart;
  result: QueryResult;
  fields: SourceField[] | null;
  name: string;
  asTable?: boolean;
}) {
  const t = useTranslations("visualisation.chart");
  const { fieldName, measureName } = useNames();
  const { locale } = useWriting();
  const plot = useMemo(() => plotOf(chart, result), [chart, result]);
  const table = useMemo(() => (asTable && plot ? tableOf(chart, result, plot) : null), [asTable, chart, result, plot]);

  const nameOfMeasure = useCallback(
    (key: string) => {
      const measure = chart.query.measures.find((m) => m.name === key);
      return measure ? measureName(measure, fields) : key;
    },
    [chart, fields, measureName],
  );
  const columnName = (column: ResultColumn) => {
    if (column.kind === "measure") return nameOfMeasure(column.key);
    const own = chart.query.dimensions.find((d) => d.field === column.key)?.label;
    return own || (!isShared(column.key) && column.label) || fieldName(column.key, fields);
  };

  if (chart.type === "kpi") {
    const key = chart.query.measures[0]?.name;
    const value = result.rows[0]?.[key];
    return (
      <div className="flex h-full min-h-0 flex-col justify-center gap-1">
        {typeof value === "number" ? (
          <p className="truncate text-3xl font-semibold text-foreground" title={numberText(value, locale)}>
            {compactNumber(value, locale)}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        )}
        <p className="truncate text-xs text-muted-foreground">
          <bdi>{nameOfMeasure(key)}</bdi>
        </p>
      </div>
    );
  }

  if (result.rows.length === 0) {
    return <p className="flex h-full items-center justify-center px-2 text-center text-sm text-muted-foreground">{t("empty")}</p>;
  }

  if (asTable || !isDrawn(chart) || !plot) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2">
        <div className="min-h-0 flex-1">
          <ResultTable columns={result.columns} rows={table?.rows ?? result.rows} labels={result.labels} name={name} columnName={columnName} />
        </div>
        <ChartNotes notes={table ? table.notes : result.truncated ? [{ kind: "truncated", shown: result.rows.length }] : []} />
      </div>
    );
  }
  return <ChartDrawing chart={chart} plot={plot} labels={result.labels} name={name} measureName={nameOfMeasure} />;
}
