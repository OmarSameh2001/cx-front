import type { EChartsCoreOption } from "echarts/core";

import { isolate, seriesName, tooltipBase, type ChartContext, type Clicked, type Drawing } from "./chart-option";
import { compactNumber, numberText, valueText } from "./format";
import type { Plot, PlotNote, Point, Spot } from "./plot";
import type { ResultColumn, Value } from "@/dto/visualisation/dashboard";

// Heatmap, scatter and map (T4.7.2, T4.7.3). Each has one colour: a cell's
// strength, or a spot's size, says how much.

// more numbers than this in the cells can't be read
const MOST_CELL_TEXTS = 80;

/** Strong enough to be seen on the card, up to the palette's first colour. */
const strength = (colour: string, part: number) => colour.replace("hsl(", "hsla(").replace(")", `, ${(0.12 + 0.88 * part).toFixed(3)})`);

const axisText = (ctx: ChartContext) => ({ color: ctx.colours.text, overflow: "truncate" as const });

export function heatmapDrawing(plot: Plot, ctx: ChartContext): Drawing {
  const { category, split, measures } = plot;
  const cells = plot.series.flatMap((s, y) => s.data.flatMap((n, x) => (n === null ? [] : [{ x, y, n }])));
  if (!category || !split || cells.length === 0) {
    return { option: {}, legend: [], notes: plot.notes, markAt: () => null };
  }
  const amounts = cells.map((c) => c.n);
  const [low, high] = [Math.min(...amounts), Math.max(...amounts)];
  const columns = plot.categories.map((c) => valueText(c, category, ctx.labels[category.key], ctx.writing));
  const rows = plot.series.map((s) => seriesName(s, plot, ctx));
  const hue = ctx.colours.series[0];
  const room = (ctx.width - 110) / plot.categories.length;
  const texts = cells.length <= MOST_CELL_TEXTS && room > 34;
  return {
    legend: [],
    notes: plot.notes,
    range: [low, high],
    markAt: ({ dataIndex }: Clicked) => {
      const cell = cells[dataIndex ?? -1];
      const row = cell && plot.series[cell.y].value;
      return cell && row !== undefined
        ? [{ field: category.key, value: plot.categories[cell.x] }, { field: split.key, value: row }]
        : null;
    },
    option: {
      animation: false,
      textStyle: { fontFamily: ctx.font },
      grid: { left: 8, right: 8, top: 8, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "axisLabel" },
      // echarts asks for one; the page draws the scale
      visualMap: { show: false, min: low, max: high === low ? low + 1 : high, inRange: { color: [strength(hue, 0), strength(hue, 1)] } },
      tooltip: {
        ...tooltipBase,
        trigger: "item",
        formatter: ({ dataIndex }: { dataIndex: number }) => {
          const c = cells[dataIndex];
          return ctx.tooltip({
            title: `${columns[c.x]} · ${rows[c.y]}`,
            rows: [{ colour: hue, name: ctx.measureName(measures[0].key), value: numberText(c.n, ctx.writing.locale) }],
          });
        },
      },
      xAxis: {
        type: "category", data: columns.map((_, i) => String(i)), inverse: ctx.rtl,
        axisTick: { show: false }, axisLine: { show: false },
        axisLabel: { ...axisText(ctx), hideOverlap: true, width: Math.max(40, Math.min(room, 140)), formatter: (_: string, i: number) => isolate(columns[i] ?? "") },
      },
      yAxis: {
        type: "category", data: rows.map((_, i) => String(i)), inverse: true, position: ctx.rtl ? "right" : "left",
        axisTick: { show: false }, axisLine: { show: false },
        axisLabel: { ...axisText(ctx), width: 100, interval: "auto", formatter: (_: string, i: number) => isolate(rows[i] ?? "") },
      },
      series: [
        {
          type: "heatmap",
          itemStyle: { borderColor: ctx.colours.surface, borderWidth: 2, borderRadius: 3 },
          label: {
            show: texts,
            formatter: ({ dataIndex }: { dataIndex: number }) => isolate(compactNumber(cells[dataIndex].n, ctx.writing.locale)),
          },
          data: cells.map((c) => ({
            value: [c.x, c.y, c.n],
            // on a strong cell, the card's own colour reads better
            label: { color: high > low && (c.n - low) / (high - low) > 0.55 ? ctx.colours.surface : ctx.colours.strongText },
          })),
        },
      ],
    },
  };
}

const nameOf = (value: Value, column: ResultColumn, ctx: ChartContext) => valueText(value, column, ctx.labels[column.key], ctx.writing);

export function scatterDrawing(
  { points, notes }: { points: Point[]; notes: PlotNote[] }, column: ResultColumn, measures: [string, string], ctx: ChartContext,
): Drawing {
  const colour = ctx.colours.series[0];
  const axis = (key: string) => ({
    type: "value",
    scale: true,
    // a point on the edge would be cut in half
    boundaryGap: ["6%", "6%"],
    name: isolate(ctx.measureName(key)),
    nameLocation: "middle",
    nameTextStyle: { color: ctx.colours.text, width: Math.max(80, ctx.width - 100), overflow: "truncate" },
    axisLabel: { color: ctx.colours.text, hideOverlap: true, formatter: (n: number) => isolate(compactNumber(n, ctx.writing.locale)) },
    axisLine: { show: false },
    splitLine: { lineStyle: { color: ctx.colours.grid, type: "solid", width: 1 } },
  });
  const option: EChartsCoreOption = {
    animation: false,
    textStyle: { fontFamily: ctx.font },
    grid: { left: 8, right: 16, top: 12, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "all" },
    tooltip: {
      ...tooltipBase,
      trigger: "item",
      formatter: ({ dataIndex }: { dataIndex: number }) => {
        const p = points[dataIndex];
        return ctx.tooltip({
          title: nameOf(p.value, column, ctx),
          rows: [p.x, p.y].map((n, i) => ({ colour, name: ctx.measureName(measures[i]), value: numberText(n, ctx.writing.locale) })),
        });
      },
    },
    xAxis: { ...axis(measures[0]), nameGap: 24, inverse: ctx.rtl },
    yAxis: { ...axis(measures[1]), nameGap: 40, nameTextStyle: { color: ctx.colours.text, width: Math.max(60, ctx.height - 60), overflow: "truncate" }, position: ctx.rtl ? "right" : "left" },
    series: [
      {
        type: "scatter",
        symbolSize: 11,
        itemStyle: { color: colour, opacity: 0.75, borderColor: ctx.colours.surface, borderWidth: 1.5 },
        data: points.map((p) => [p.x, p.y]),
      },
    ],
  };
  return {
    option, notes, legend: [],
    markAt: ({ dataIndex }) => (points[dataIndex ?? -1] ? [{ field: column.key, value: points[dataIndex ?? -1].value }] : null),
  };
}

// ── the map ───────────────────────────────────────────────────────────────────

export const MAP_NAME = "outlines";
const SMALLEST = 10;
const LARGEST = 34;
// degrees: nearer than this there are only empty outlines
const NEAREST = 6;

/** The corner to corner that holds every spot, in the shape of the drawing. */
export function boundsOf(spots: Pick<Spot, "latitude" | "longitude">[], width: number, height: number): [[number, number], [number, number]] {
  const [lats, lngs] = [spots.map((s) => s.latitude), spots.map((s) => s.longitude)];
  const [south, north, west, east] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  const [lat, lng] = [(south + north) / 2, (west + east) / 2];
  // a degree along a parallel gets shorter away from the equator
  const narrow = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const shape = width > 0 && height > 0 ? width / height : 1.6;
  const tall = Math.min(170, Math.max(NEAREST, (north - south) * 1.35, ((east - west) * 1.35 * narrow) / shape));
  const wide = Math.min(360, (tall * shape) / narrow);
  return [[lng - wide / 2, lat + tall / 2], [lng + wide / 2, lat - tall / 2]];
}

export function mapDrawing(
  { spots, notes }: { spots: Spot[]; notes: PlotNote[] }, column: ResultColumn, measure: string, ctx: ChartContext,
): Drawing {
  const colour = ctx.colours.series[0];
  const most = Math.max(...spots.map((s) => Math.abs(s.amount)), 0);
  const [upper, lower] = boundsOf(spots, ctx.width, ctx.height);
  // the area says how much, not the width
  const size = (n: number) => (most === 0 ? SMALLEST : SMALLEST + (LARGEST - SMALLEST) * Math.sqrt(Math.abs(n) / most));
  const label = spots.length <= 12;
  return {
    legend: [],
    notes,
    markAt: ({ dataIndex, seriesId }) =>
      seriesId === "spots" && spots[dataIndex ?? -1] ? [{ field: column.key, value: spots[dataIndex ?? -1].value }] : null,
    option: {
      animation: false,
      textStyle: { fontFamily: ctx.font },
      tooltip: {
        ...tooltipBase,
        trigger: "item",
        formatter: ({ dataIndex, seriesId }: { dataIndex: number; seriesId?: string }) =>
          seriesId !== "spots" ? "" : ctx.tooltip({
            title: nameOf(spots[dataIndex].value, column, ctx),
            rows: [{ colour, name: ctx.measureName(measure), value: numberText(spots[dataIndex].amount, ctx.writing.locale) }],
          }),
      },
      geo: {
        map: MAP_NAME, silent: true, roam: false, left: 0, right: 0, top: 0, bottom: 0,
        boundingCoords: [upper, lower],
        clip: true,
        itemStyle: { areaColor: ctx.colours.grid, borderColor: ctx.colours.surface, borderWidth: 1 },
      },
      series: [
        {
          id: "spots",
          type: "scatter",
          coordinateSystem: "geo",
          itemStyle: { color: colour, opacity: 0.8, borderColor: ctx.colours.surface, borderWidth: 1.5 },
          labelLayout: { hideOverlap: true },
          label: {
            show: label, position: "bottom", color: ctx.colours.strongText, width: 120, overflow: "truncate",
            formatter: ({ dataIndex }: { dataIndex: number }) => isolate(nameOf(spots[dataIndex].value, column, ctx)),
          },
          data: spots.map((s) => ({ value: [s.longitude, s.latitude, s.amount], symbolSize: size(s.amount) })),
        },
      ],
    },
  };
}
