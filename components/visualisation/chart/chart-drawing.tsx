"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { init, use as register, type EChartsType } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useLocale, useTranslations } from "next-intl";

import type { Chart, QueryResult } from "@/dto/visualisation/dashboard";
import { directionOf } from "@/i18n/locales";
import { colouredKeys, drawingOf, type Tip } from "@/utils/visualisation/chart-option";
import { assignSlots, type Plot } from "@/utils/visualisation/plot";
import { useWriting } from "../texts";
import { ChartNotes } from "./chart-notes";
import { useChartColours } from "./use-chart-colours";

// The only place that knows echarts, with just the parts it draws with. It is
// loaded with the first chart of a page (chart-view.tsx).
register([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, SVGRenderer]);

function part(tag: string, className: string, text?: string) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** The tooltip as elements: names are other people's words, so they are only ever text. */
function tipElement(tip: Tip, dir: string): HTMLElement {
  const box = part("div", "max-w-64 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md whitespace-normal break-words");
  box.dir = dir;
  box.append(part("bdi", "block font-medium", tip.title));
  for (const row of tip.rows) {
    const line = part("div", "mt-1 flex items-center gap-2");
    const mark = part("span", "h-0.5 w-3 shrink-0 rounded-full");
    mark.style.backgroundColor = row.colour;
    line.append(mark, part("strong", "font-semibold", row.value), part("bdi", "min-w-0 text-muted-foreground", row.name));
    box.append(line);
  }
  return box;
}

/** A bar, line or pie chart, its legend, and what isn't drawn. */
export default function ChartDrawing({
  chart, plot, labels, name, measureName,
}: {
  chart: Chart & { type: "bar" | "line" | "pie" };
  plot: Plot;
  labels: QueryResult["labels"];
  name: string;
  measureName: (key: string) => string;
}) {
  const t = useTranslations("visualisation.chart");
  const dir = directionOf(useLocale());
  const writing = useWriting();
  const colours = useChartColours();
  const box = useRef<HTMLDivElement>(null);
  const drawn = useRef<EChartsType | null>(null);
  const [width, setWidth] = useState(0);
  const [font, setFont] = useState("sans-serif");

  // each value keeps its colour while the chart is on the page
  const [kept, setKept] = useState<Record<string, number>>({});
  const agg = chart.query.measures[0]?.agg;
  const canAdd = agg === "count" || agg === "sum";
  const slots = assignSlots(kept, colouredKeys(chart.type, plot, canAdd));
  if (slots !== kept) setKept(slots);

  const drawing = useMemo(
    () =>
      drawingOf(chart.type, plot, canAdd, {
        rtl: dir === "rtl",
        writing,
        font,
        colours,
        slots,
        width,
        labels,
        measureName,
        restName: t("rest"),
        tooltip: (tip) => tipElement(tip, dir),
      }),
    [chart.type, plot, canAdd, dir, writing, font, colours, slots, width, labels, measureName, t],
  );

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const instance = init(element, null, { renderer: "svg" });
    drawn.current = instance;
    const measure = () => {
      if (element.clientWidth === 0) return;
      instance.resize();
      setWidth(element.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    setFont(getComputedStyle(element).fontFamily);
    return () => {
      observer.disconnect();
      instance.dispose();
      drawn.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (width === 0 || !drawn.current) return;
    drawn.current.setOption(drawing.option, { notMerge: true });
    // now, not on the next frame: printing doesn't wait for one
    drawn.current.getZr().flush();
  }, [drawing, width]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {drawing.legend.length > 0 && (
        <ul aria-label={t("legend")} className="flex max-h-16 shrink-0 flex-wrap gap-x-3 gap-y-1 overflow-y-auto text-xs text-muted-foreground">
          {drawing.legend.map((item) => (
            <li key={item.key} className="inline-flex min-w-0 max-w-full items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`shrink-0 rounded-sm ${chart.type === "line" ? "h-0.5 w-3" : "h-2.5 w-2.5"}`}
                style={{ backgroundColor: item.slot === null ? "hsl(var(--muted-foreground))" : `hsl(var(--chart-${item.slot + 1}))` }}
              />
              <bdi className="min-w-0 truncate" title={item.name}>{item.name}</bdi>
            </li>
          ))}
        </ul>
      )}
      <div className="relative min-h-32 flex-1">
        {/* laid out left to right in every language: echarts places its text so (see isolate()) */}
        <div ref={box} role="img" aria-label={t("label", { name, type: t(`types.${chart.type}`) })} dir="ltr" className="absolute inset-0" />
      </div>
      <ChartNotes notes={drawing.notes} />
    </div>
  );
}
