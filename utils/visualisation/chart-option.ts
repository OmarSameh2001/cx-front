import type { EChartsCoreOption } from "echarts/core";

import type { Mark, QueryResult } from "@/dto/visualisation/dashboard";
import { compactNumber, dayOf, numberText, valueText, type Writing } from "./format";
import { slicesOf, type Plot, type PlotNote, type PlotSeries, type Slice } from "./plot";

// A plot as echarts draws it (T3.8.6). Names on a chart are other people's
// words. They reach echarts only as the text of its SVG labels: never as a
// name it looks up, a template it reads, or HTML. The tooltip is a list of
// texts that the caller turns into elements.

export interface ChartColours {
  // --chart-1 to --chart-8
  series: string[];
  // the small slices of a pie, together
  rest: string;
  text: string;
  // on a coloured cell, or beside a spot
  strongText: string;
  grid: string;
  // what the chart lies on
  surface: string;
}

export interface TipRow {
  colour: string;
  name: string;
  value: string;
}

export interface Tip {
  title: string;
  rows: TipRow[];
}

export interface ChartContext {
  rtl: boolean;
  writing: Writing;
  // of the page around it
  font: string;
  colours: ChartColours;
  // of each series or slice, by its key: assignSlots()
  slots: Record<string, number>;
  // of the drawing, in pixels
  width: number;
  height: number;
  labels: QueryResult["labels"];
  measureName: (key: string) => string;
  // the smaller slices together
  restName: string;
  // an element, or in a test the tip itself
  tooltip: (tip: Tip) => unknown;
}

export interface LegendItem {
  key: string;
  name: string;
  // of the palette; null: the colour of the rest
  slot: number | null;
}

export interface Drawing {
  option: EChartsCoreOption;
  // drawn by the page as text beside a swatch
  legend: LegendItem[];
  notes: PlotNote[];
  // from the palest to the strongest, where a colour is an amount
  range?: [number, number];
  /** What was clicked, as the chart's values; null: nothing of its own. */
  markAt: (clicked: Clicked) => Mark | null;
}

export interface Clicked {
  dataIndex?: number;
  seriesId?: string;
}

// those drawn from a plot; the others have a file of their own
export type PlottedType = "bar" | "stacked_bar" | "line" | "pie";

/**
 * Text of a label, kept in its own direction: the drawing itself is laid out
 * left to right in every language, because echarts places its text that way.
 */
export const isolate = (text: string) => `\u2068${text}\u2069`;

const WIDEST_LABEL = 140;
const NARROWEST_LABEL = 44;
// a slanted label needs this much of the axis
const SLANTED_LABEL = 22;

export function seriesName(series: PlotSeries, plot: Plot, ctx: Pick<ChartContext, "labels" | "writing" | "measureName">): string {
  if (series.value === undefined || !plot.split) return ctx.measureName(series.measure.key);
  const name = valueText(series.value, plot.split, ctx.labels[plot.split.key], ctx.writing);
  return plot.measures.length > 1 ? `${name} · ${ctx.measureName(series.measure.key)}` : name;
}

/** What has a colour of its own on this chart: the keys assignSlots() takes. */
export function colouredKeys(type: PlottedType, plot: Plot, canAdd: boolean): string[] {
  if (type !== "pie") return plot.series.map((s) => s.key);
  return slicesOf(plot, canAdd).slices.filter((s) => s.value !== undefined).map((s) => s.key);
}

/** Days within one year don't repeat it on the axis. */
function needsYear(plot: Plot): boolean {
  const years = plot.categories.map((c) => dayOf(c)?.getUTCFullYear()).filter((y) => y !== undefined);
  return new Set(years).size > 1;
}

function pieDrawing(plot: Plot, canAdd: boolean, ctx: ChartContext): Drawing {
  const { slices, notes } = slicesOf(plot, canAdd);
  const total = slices.reduce((sum, s) => sum + s.amount, 0);
  const name = (s: Slice) =>
    s.value === undefined || !plot.category
      ? ctx.restName
      : valueText(s.value, plot.category, ctx.labels[plot.category.key], ctx.writing);
  const slotOf = (s: Slice) => (s.value === undefined ? null : (ctx.slots[s.key] ?? 0));
  const colour = (s: Slice) => {
    const slot = slotOf(s);
    return slot === null ? ctx.colours.rest : ctx.colours.series[slot];
  };
  const percent = (s: Slice) =>
    new Intl.NumberFormat(ctx.writing.locale, { style: "percent", maximumFractionDigits: 0 }).format(total > 0 ? s.amount / total : 0);
  return {
    markAt: ({ dataIndex }) => {
      const slice = slices[dataIndex ?? -1];
      return slice?.value === undefined || !plot.category ? null : [{ field: plot.category.key, value: slice.value }];
    },
    legend: slices.map((s) => ({ key: s.key, name: name(s), slot: slotOf(s) })),
    notes: [...plot.notes, ...notes],
    option: {
      animation: false,
      textStyle: { fontFamily: ctx.font },
      tooltip: {
        ...tooltipBase,
        trigger: "item",
        formatter: (p: { dataIndex: number }) => {
          const s = slices[p.dataIndex];
          // shares say something only of amounts that add up
          const value = numberText(s.amount, ctx.writing.locale) + (canAdd ? ` (${percent(s)})` : "");
          return ctx.tooltip({ title: name(s), rows: [{ colour: colour(s), name: ctx.measureName(plot.measures[0].key), value }] });
        },
      },
      series: [
        {
          type: "pie",
          radius: "72%",
          clockwise: !ctx.rtl,
          label: {
            color: ctx.colours.text,
            formatter: (p: { dataIndex: number }) =>
              isolate(canAdd ? percent(slices[p.dataIndex]) : numberText(slices[p.dataIndex].amount, ctx.writing.locale)),
          },
          labelLine: { length: 6, length2: 6, lineStyle: { color: ctx.colours.grid } },
          // too thin for its label: the legend and the tooltip tell it
          minShowLabelAngle: 12,
          // the slices are told apart by a gap, not by a line around them
          itemStyle: { borderColor: ctx.colours.surface, borderWidth: slices.length > 1 ? 2 : 0 },
          data: slices.map((s, i) => ({ name: String(i), value: s.amount, itemStyle: { color: colour(s) } })),
        },
      ],
    },
  };
}

// the page's own element is the whole tooltip: colours and direction are its classes
export const tooltipBase = {
  confine: true,
  backgroundColor: "transparent",
  borderWidth: 0,
  padding: 0,
  extraCssText: "box-shadow:none;",
};

/** What a chart draws. `canAdd`: its measure is a count or a sum. */
export function drawingOf(type: PlottedType, plot: Plot, canAdd: boolean, ctx: ChartContext): Drawing {
  if (type === "pie") return pieDrawing(plot, canAdd, ctx);
  const { category } = plot;
  if (!category) return { option: {}, legend: [], notes: plot.notes, markAt: () => null };
  const { locale } = ctx.writing;
  const names = ctx.labels[category.key];
  const year = needsYear(plot);
  const full = plot.categories.map((c) => valueText(c, category, names, ctx.writing));
  const short = plot.categories.map((c) => isolate(valueText(c, category, names, ctx.writing, { year })));
  // one series has the first colour, whatever it is called
  const slotOf = (s: PlotSeries) => (plot.series.length === 1 ? 0 : (ctx.slots[s.key] ?? 0));
  const seriesNames = plot.series.map((s) => seriesName(s, plot, ctx));
  const room = Math.floor((ctx.width - 56) / Math.max(1, plot.categories.length)) - 8;
  const everyLabel = room >= NARROWEST_LABEL;
  // the days between two can be guessed; the names between two can't
  const slanted = !everyLabel && category.type !== "date" && room + 8 >= SLANTED_LABEL;
  const line = type === "line";

  const stacked = type === "stacked_bar";

  return {
    markAt: ({ dataIndex, seriesId }) => {
      const s = plot.series.find((one) => one.key === seriesId);
      if (!s || dataIndex === undefined || dataIndex >= plot.categories.length) return null;
      const at: Mark = [{ field: category.key, value: plot.categories[dataIndex] }];
      return plot.split && s.value !== undefined ? [...at, { field: plot.split.key, value: s.value }] : at;
    },
    legend: plot.series.length > 1 ? plot.series.map((s, i) => ({ key: s.key, name: seriesNames[i], slot: slotOf(s) })) : [],
    notes: plot.notes,
    option: {
      animation: false,
      textStyle: { fontFamily: ctx.font },
      grid: { left: 8, right: 8, top: 14, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "axisLabel" },
      tooltip: {
        ...tooltipBase,
        trigger: "axis",
        axisPointer: {
          type: line ? "line" : "shadow",
          lineStyle: { color: ctx.colours.text, type: "solid", width: 1 },
          shadowStyle: { color: ctx.colours.grid, opacity: 0.4 },
          label: { show: false },
        },
        formatter: (params: { dataIndex: number } | { dataIndex: number }[]) => {
          const at = (Array.isArray(params) ? params[0] : params)?.dataIndex ?? 0;
          return ctx.tooltip({
            title: full[at] ?? "",
            rows: plot.series.map((s, i) => ({
              colour: ctx.colours.series[slotOf(s)],
              name: seriesNames[i],
              value: valueText(s.data[at], s.measure, undefined, ctx.writing),
            })),
          });
        },
      },
      xAxis: {
        type: "category",
        // their numbers, so two with the same name stay two
        data: plot.categories.map((_, i) => String(i)),
        inverse: ctx.rtl,
        boundaryGap: !line || plot.categories.length === 1,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: ctx.colours.grid } },
        axisLabel: {
          color: ctx.colours.text,
          formatter: (_: string, i: number) => short[i] ?? "",
          hideOverlap: true,
          interval: everyLabel || slanted ? 0 : "auto",
          rotate: slanted ? (ctx.rtl ? -45 : 45) : 0,
          width: everyLabel ? Math.min(room, WIDEST_LABEL) : WIDEST_LABEL / 2,
          overflow: "truncate",
        },
      },
      yAxis: {
        type: "value",
        position: ctx.rtl ? "right" : "left",
        // a half response is no tick
        ...(canAdd ? { minInterval: plot.series.every((s) => s.data.every((n) => n === null || Number.isInteger(n))) ? 1 : 0 } : {}),
        axisLabel: { color: ctx.colours.text, formatter: (n: number) => isolate(compactNumber(n, locale)) },
        splitLine: { lineStyle: { color: ctx.colours.grid, type: "solid", width: 1 } },
      },
      // the axis turns the categories around, but not the bars of each
      series: (ctx.rtl && !line && !stacked ? [...plot.series].reverse() : plot.series).map((s) => {
        const colour = ctx.colours.series[slotOf(s)];
        if (line) return lineSeries(s, colour, ctx);
        return stacked ? stackedSeries(s, colour, ctx) : barSeries(s, colour);
      }),
    },
  };
}

function barSeries(s: PlotSeries, colour: string) {
  return {
    type: "bar",
    id: s.key,
    barMaxWidth: 24,
    barGap: "10%",
    itemStyle: { color: colour },
    // rounded where the value ends, square on the baseline
    data: s.data.map((n) => (n === null ? null : { value: n, itemStyle: { borderRadius: n < 0 ? [0, 0, 4, 4] : [4, 4, 0, 0] } })),
  };
}

function stackedSeries(s: PlotSeries, colour: string, ctx: ChartContext) {
  return {
    type: "bar",
    id: s.key,
    stack: "all",
    barMaxWidth: 32,
    // the parts are told apart by a gap
    itemStyle: { color: colour, borderColor: ctx.colours.surface, borderWidth: 1 },
    data: s.data,
  };
}

// more points than this are a line, not dots
const MOST_DOTS = 40;

function lineSeries(s: PlotSeries, colour: string, ctx: ChartContext) {
  const { data } = s;
  // a point between two gaps has no line to be seen by
  const alone = (i: number) => (data[i - 1] ?? null) === null && (data[i + 1] ?? null) === null;
  return {
    type: "line",
    id: s.key,
    connectNulls: false,
    showSymbol: true,
    showAllSymbol: true,
    symbolSize: 8,
    lineStyle: { color: colour, width: 2, cap: "round", join: "round" },
    itemStyle: { color: colour, borderColor: ctx.colours.surface, borderWidth: data.length <= MOST_DOTS ? 2 : 0 },
    data: data.map((n, i) => (n === null ? null : { value: n, symbol: data.length <= MOST_DOTS || alone(i) ? "circle" : "none" })),
  };
}
