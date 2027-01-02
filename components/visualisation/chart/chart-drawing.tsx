"use client";

import { useMemo, useState } from "react";
import { BarChart, HeatmapChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { GridComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { use as register } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useLocale, useTranslations } from "next-intl";

import type { Chart, Mark, QueryResult } from "@/dto/visualisation/dashboard";
import { directionOf } from "@/i18n/locales";
import { colouredKeys, drawingOf, type ChartContext, type PlottedType } from "@/utils/visualisation/chart-option";
import { heatmapDrawing, scatterDrawing } from "@/utils/visualisation/chart-option-more";
import { numberText } from "@/utils/visualisation/format";
import { assignSlots, pointsOf, type Plot } from "@/utils/visualisation/plot";
import { useWriting } from "../texts";
import { ChartNotes } from "./chart-notes";
import { tipElement } from "./tip-element";
import { useChartColours } from "./use-chart-colours";
import { useDrawn, useEchart } from "./use-echart";

// The only place that knows echarts, beside the map (map-drawing.tsx), with
// just the parts it draws with. It is loaded with the first chart of a page
// (chart-view.tsx).
register([BarChart, HeatmapChart, LineChart, PieChart, ScatterChart, GridComponent, TooltipComponent, VisualMapComponent, SVGRenderer]);

export type DrawnType = PlottedType | "heatmap" | "scatter";
export interface DrawingProps {
  chart: Chart;
  result: QueryResult;
  plot: Plot;
  name: string;
  measureName: (key: string) => string;
  // a mark was clicked; not given, nothing can be
  onMark?: (mark: Mark) => void;
}

/** A bar, line, pie, heatmap or scatter chart, its legend, and what isn't drawn. */
export default function ChartDrawing({ chart, type, result, plot, name, measureName, onMark }: DrawingProps & { type: DrawnType }) {
  const t = useTranslations("visualisation.chart");
  const dir = directionOf(useLocale());
  const writing = useWriting();
  const colours = useChartColours();
  const { labels } = result;
  const echart = useEchart();
  const { box, width, height, font } = echart;

  // each value keeps its colour while the chart is on the page
  const [kept, setKept] = useState<Record<string, number>>({});
  const agg = chart.query.measures[0]?.agg;
  const canAdd = agg === "count" || agg === "sum";
  const slots = type === "heatmap" || type === "scatter" ? kept : assignSlots(kept, colouredKeys(type, plot, canAdd));
  if (slots !== kept) setKept(slots);

  const drawing = useMemo(() => {
    const context: ChartContext = {
      rtl: dir === "rtl", writing, font, colours, slots, width, height, labels, measureName, restName: t("rest"),
      tooltip: (tip) => tipElement(tip, dir),
    };
    if (type === "heatmap") return heatmapDrawing(plot, context);
    if (type === "scatter" && plot.category) {
      const [x, y] = chart.query.measures;
      return scatterDrawing(pointsOf(chart, result), plot.category, [x.name, y.name], context);
    }
    return drawingOf(type as PlottedType, plot, canAdd, context);
  }, [chart, result, type, plot, canAdd, dir, writing, font, colours, slots, width, height, labels, measureName, t]);
  useDrawn(echart, drawing.option, (clicked) => {
    const mark = drawing.markAt(clicked);
    if (mark) onMark?.(mark);
  });
  const { range } = drawing;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {drawing.legend.length > 0 && (
        <ul aria-label={t("legend")} className="flex max-h-16 shrink-0 flex-wrap gap-x-3 gap-y-1 overflow-y-auto text-xs text-muted-foreground">
          {drawing.legend.map((item) => (
            <li key={item.key} className="inline-flex min-w-0 max-w-full items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`shrink-0 rounded-sm ${type === "line" ? "h-0.5 w-3" : "h-2.5 w-2.5"}`}
                style={{ backgroundColor: item.slot === null ? "hsl(var(--muted-foreground))" : `hsl(var(--chart-${item.slot + 1}))` }}
              />
              <bdi className="min-w-0 truncate" title={item.name}>{item.name}</bdi>
            </li>
          ))}
        </ul>
      )}
      {range && (
        <p className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{numberText(range[0], writing.locale)}</span>
          <span
            aria-hidden="true"
            className="h-2 w-24 rounded-sm"
            style={{ backgroundImage: `linear-gradient(to ${dir === "rtl" ? "left" : "right"}, hsl(var(--chart-1) / 0.12), hsl(var(--chart-1)))` }}
          />
          <span>{numberText(range[1], writing.locale)}</span>
        </p>
      )}
      <div className="relative min-h-32 flex-1">
        {/* laid out left to right in every language: echarts places its text so (see isolate()) */}
        <div ref={box} role="img" aria-label={t("label", { name, type: t(`types.${type}`) })} dir="ltr" className="absolute inset-0" />
      </div>
      <ChartNotes notes={drawing.notes} />
    </div>
  );
}
