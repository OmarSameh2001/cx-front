"use client";

import { useCallback, useMemo } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import type { Chart, Mark, QueryResult, ResultColumn, SourceField } from "@/dto/visualisation/dashboard";
import { compactNumber, numberText } from "@/utils/visualisation/format";
import { npsOf, plotOf, stepsOf, tableOf } from "@/utils/visualisation/plot";
import { useNames, useWriting } from "../texts";
import type { DrawnType } from "./chart-drawing";
import { ChartNotes } from "./chart-notes";
import { FunnelView } from "./funnel-view";
import { NpsGauge } from "./nps-gauge";
import { ResultTable } from "./result-table";
import { ValuesForReaders } from "./values-for-readers";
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

const MapDrawing = dynamic(() => import("./map-drawing"), { ssr: false, loading: Loading });

const DRAWN: DrawnType[] = ["bar", "stacked_bar", "line", "pie", "heatmap", "scatter"];

/** What a chart's measures and columns are called, on the page and in its CSV. */
export function useColumnNames(chart: Chart, result: QueryResult | null, fields: SourceField[] | null) {
  const { fieldName, measureName } = useNames();
  const nameOfMeasure = useCallback(
    (key: string) => {
      const measure = chart.query.measures.find((m) => m.name === key);
      if (!measure) return key;
      // a calculated measure's name comes with its numbers
      const told = measure.agg === "calculated" ? result?.columns.find((c) => c.key === key)?.label : "";
      return told || measureName(measure, fields);
    },
    [chart, result, fields, measureName],
  );
  const columnName = (column: ResultColumn) => {
    if (column.kind === "measure") return nameOfMeasure(column.key);
    const own = chart.query.dimensions.find((d) => d.field === column.key)?.label;
    return own || (!isShared(column.key) && column.label) || fieldName(column.key, fields);
  };
  return { nameOfMeasure, columnName };
}

/** A chart and the answer to its query: drawn, or as a table. */
export function ChartView({
  chart, result, fields, name, asTable = false, onMark,
}: {
  chart: Chart;
  result: QueryResult;
  fields: SourceField[] | null;
  name: string;
  asTable?: boolean;
  // asks what is behind a mark, or a row of the table (T4.7.4)
  onMark?: (mark: Mark) => void;
}) {
  const t = useTranslations("visualisation.chart");
  const { nameOfMeasure, columnName } = useColumnNames(chart, result, fields);
  const { locale } = useWriting();
  const plot = useMemo(() => plotOf(chart, result), [chart, result]);
  const table = useMemo(() => (plot ? tableOf(chart, result, plot) : null), [chart, result, plot]);
  const funnel = useMemo(() => (plot && chart.type === "funnel" ? stepsOf(result, plot) : null), [chart, result, plot]);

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

  if (asTable || chart.type === "table" || !plot || !table) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2">
        <div className="min-h-0 flex-1">
          <ResultTable columns={result.columns} rows={table?.rows ?? result.rows} labels={result.labels} name={name} columnName={columnName} onMark={onMark} />
        </div>
        <ChartNotes notes={table ? table.notes : result.truncated ? [{ kind: "truncated", shown: result.rows.length }] : []} />
      </div>
    );
  }
  const shared = { chart, result, plot, name, measureName: nameOfMeasure, onMark };
  const nps = chart.type === "nps" ? npsOf(chart, result) : null;
  const drawn = DRAWN.find((type) => type === chart.type);
  return (
    <div className="h-full min-h-0">
      {chart.type === "nps" ? (
        nps ? (
          <NpsGauge nps={nps} name={name} />
        ) : (
          <p className="flex h-full items-center justify-center px-2 text-center text-sm text-muted-foreground">{t("empty")}</p>
        )
      ) : funnel ? (
        <FunnelView {...funnel} plot={plot} labels={result.labels} name={name} measureName={nameOfMeasure} onMark={onMark} />
      ) : chart.type === "map" ? (
        <MapDrawing {...shared} />
      ) : drawn ? (
        <ChartDrawing {...shared} type={drawn} />
      ) : null}
      {/* a funnel is a list of its values already */}
      {!funnel && <ValuesForReaders columns={result.columns} rows={table.rows} labels={result.labels} name={name} columnName={columnName} />}
    </div>
  );
}
