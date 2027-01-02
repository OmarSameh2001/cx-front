"use client";

import { useMemo } from "react";
import { ScatterChart } from "echarts/charts";
import { GeoComponent, TooltipComponent } from "echarts/components";
import { registerMap, use as register } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useLocale, useTranslations } from "next-intl";

import { directionOf } from "@/i18n/locales";
import { MAP_NAME, mapDrawing } from "@/utils/visualisation/chart-option-more";
import { spotsOf } from "@/utils/visualisation/plot";
// Countries' outlines, made simpler: Natural Earth 1:50m, in the public domain.
// They are in the app, so no other server learns who looks at which places.
import outlines from "@/utils/visualisation/outlines.json";
import { useWriting } from "../texts";
import type { DrawingProps } from "./chart-drawing";
import { ChartNotes } from "./chart-notes";
import { tipElement } from "./tip-element";
import { useChartColours } from "./use-chart-colours";
import { useDrawn, useEchart } from "./use-echart";

register([ScatterChart, GeoComponent, TooltipComponent, SVGRenderer]);
registerMap(MAP_NAME, outlines as unknown as Parameters<typeof registerMap>[1]);

/** The units or branches of a chart where they are, the larger the more (T4.7.3). */
export default function MapDrawing({ chart, result, plot, name, measureName, onMark }: DrawingProps) {
  const t = useTranslations("visualisation.chart");
  const dir = directionOf(useLocale());
  const writing = useWriting();
  const colours = useChartColours();
  const echart = useEchart();
  const { box, width, height, font } = echart;
  const found = useMemo(() => spotsOf(chart, result), [chart, result]);
  const column = plot.category;
  const drawing = useMemo(
    () =>
      column && found.spots.length > 0
        ? mapDrawing(found, column, chart.query.measures[0].name, {
            rtl: dir === "rtl", writing, font, colours, slots: {}, width, height, labels: result.labels, measureName, restName: "",
            tooltip: (tip) => tipElement(tip, dir),
          })
        : null,
    [found, column, chart, dir, writing, font, colours, width, height, result, measureName],
  );
  useDrawn(echart, useMemo(() => drawing?.option ?? {}, [drawing]), (clicked) => {
    const mark = drawing?.markAt(clicked);
    if (mark) onMark?.(mark);
  });

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="relative min-h-32 flex-1 overflow-hidden rounded-md">
        <div
          ref={box}
          role="img"
          aria-label={t("label", { name, type: t("types.map") })}
          dir="ltr"
          className={`absolute inset-0 ${drawing ? "" : "invisible"}`}
        />
        {!drawing && (
          <p className="absolute inset-0 flex items-center justify-center px-2 text-center text-sm text-muted-foreground">{t("noPlaces")}</p>
        )}
      </div>
      <ChartNotes notes={found.notes} />
    </div>
  );
}
