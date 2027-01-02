import { expect, test } from "@playwright/test";

import type { Chart, FormSource, QueryResult, ResultColumn, ResultRow, SourceField } from "../dto/visualisation/dashboard";
import { evaluateRule, validateRule, type Rule } from "../utils/rules/engine";
import { chartProblem, newChart, withAggregate, withQuery, withType } from "../utils/visualisation/chart-document";
import { drawingOf, isolate, type ChartContext, type Tip } from "../utils/visualisation/chart-option";
import { isComplete, operatorsFor, rowsToRule, ruleToRows, type FilterRow } from "../utils/visualisation/filter-rows";
import { compactNumber, periodText, valueText, type Writing } from "../utils/visualisation/format";
import { COLUMNS, compact, moveStep, moveTo, overlaps, placeFor, resizeTo } from "../utils/visualisation/layout";
import { createLimiter } from "../utils/visualisation/limiter";
import { assignSlots, periodsBetween, plotOf, slicesOf, tableOf } from "../utils/visualisation/plot";
import {
  activeOf, mergeChoices, mergeFields, notApplied, placesOf, placesQuery, rangeProblem, readFilters, toRequest, writeFilters,
} from "../utils/visualisation/url-filters";

// E3.8: the parts of the dashboards that can be wrong without a page: the
// grid, what is filled in, what echarts is given, the filters in the address
// and the editor's filter rows. Needs no server: everything runs in Node.

// ── the grid ────────────────────────────────────────────────────────────────

const box = (id: string, x: number, y: number, w: number, h: number) => ({ id, x, y, w, h });
type Box = ReturnType<typeof box>;

function expectTidy(items: Box[], what: string) {
  for (const a of items) {
    expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= COLUMNS, `${what}: ${a.id} is on the grid`).toBe(true);
    for (const b of items) expect(overlaps(a, b), `${what}: ${a.id} over ${b.id}`).toBe(false);
    if (a.y > 0) {
      const up = { ...a, y: a.y - 1 };
      expect(items.some((b) => overlaps(up, b)), `${what}: ${a.id} has an empty row above it`).toBe(true);
    }
  }
}

test.describe("grid", () => {
  const page = [box("a", 0, 0, 6, 4), box("b", 6, 0, 6, 4), box("c", 0, 4, 12, 3)];

  test("a widget put on another pushes it down", () => {
    const next = moveTo(page, "c", { x: 0, y: 0 });
    expect(next).toEqual([box("a", 0, 3, 6, 4), box("b", 6, 3, 6, 4), box("c", 0, 0, 12, 3)]);
  });

  test("the empty rows left behind close", () => {
    expect(compact([box("a", 0, 5, 4, 2), box("b", 0, 20, 4, 2)])).toEqual([box("a", 0, 0, 4, 2), box("b", 0, 2, 4, 2)]);
  });

  test("places and sizes stay on the grid", () => {
    expect(moveTo(page, "a", { x: 99, y: -5 }).find((w) => w.id === "a")).toMatchObject({ x: 6, y: 0 });
    expect(resizeTo(page, "b", { w: 99, h: 0 }).find((w) => w.id === "b")).toMatchObject({ x: 6, w: 6, h: 2 });
    expect(resizeTo(page, "a", { w: 0, h: 500 }).find((w) => w.id === "a")).toMatchObject({ w: 2, h: 20 });
  });

  test("the same list comes back when nothing changes, and the given one is never changed", () => {
    const before = JSON.stringify(page);
    expect(moveTo(page, "a", { x: 0, y: 0 })).toBe(page);
    expect(moveStep(page, "a", "start")).toBe(page);
    expect(moveStep(page, "a", "up")).toBe(page);
    expect(moveStep(page, "c", "down")).toBe(page);
    expect(moveTo(page, "nobody", { x: 1, y: 1 })).toBe(page);
    moveTo(page, "c", { x: 0, y: 0 });
    expect(JSON.stringify(page)).toBe(before);
  });

  test("the buttons go past the neighbour, and back", () => {
    const column = [box("a", 0, 0, 6, 4), box("b", 0, 4, 6, 2)];
    const down = moveStep(column, "a", "down");
    expect(down).toEqual([box("a", 0, 2, 6, 4), box("b", 0, 0, 6, 2)]);
    expect(moveStep(down, "a", "up")).toEqual(column);
    expect(moveStep(column, "a", "end")[0]).toMatchObject({ x: 1 });
  });

  test("a new widget takes the first gap that fits it", () => {
    expect(placeFor([], { w: 6, h: 4 })).toEqual({ x: 0, y: 0, w: 6, h: 4 });
    expect(placeFor([box("a", 0, 0, 6, 4)], { w: 6, h: 4 })).toEqual({ x: 6, y: 0, w: 6, h: 4 });
    expect(placeFor([box("a", 0, 0, 8, 4)], { w: 6, h: 4 })).toEqual({ x: 0, y: 4, w: 6, h: 4 });
    // the gap is too low for it: it would lie over the row below
    expect(placeFor([box("a", 0, 0, 6, 4), box("b", 0, 4, 12, 4)], { w: 6, h: 5 })).toEqual({ x: 0, y: 8, w: 6, h: 5 });
  });

  test("whatever is done to it, nothing overlaps and nothing floats", () => {
    // the same moves on every run
    let seed = 7;
    const pick = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    let items = compact(Array.from({ length: 12 }, (_, i) => box(`w${i}`, 0, i * 4, 2 + pick(6), 2 + pick(4))));
    for (let i = 0; i < 400; i++) {
      const id = `w${pick(12)}`;
      const kind = pick(3);
      if (kind === 0) items = moveTo(items, id, { x: pick(14) - 1, y: pick(30) - 1 });
      else if (kind === 1) items = resizeTo(items, id, { w: pick(14), h: pick(8) });
      else items = moveStep(items, id, (["start", "end", "up", "down"] as const)[pick(4)]);
      expectTidy(items, `step ${i}`);
    }
  });
});

// ── four at a time ──────────────────────────────────────────────────────────

test.describe("limiter", () => {
  test("never more than the limit, in order, and a failure frees its place", async () => {
    const run = createLimiter(2);
    let now = 0;
    let most = 0;
    const order: number[] = [];
    const jobs = [0, 1, 2, 3, 4].map((n) =>
      run(async () => {
        now += 1;
        most = Math.max(most, now);
        order.push(n);
        await new Promise((r) => setTimeout(r, 5));
        now -= 1;
        if (n === 1) throw new Error("no");
        return n;
      }).catch(() => -1),
    );
    expect(await Promise.all(jobs)).toEqual([0, -1, 2, 3, 4]);
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4]);
  });

  test("one that is stopped while it waits never starts", async () => {
    const run = createLimiter(1);
    let release = () => {};
    const first = run(() => new Promise<void>((r) => (release = r)));
    const controller = new AbortController();
    let started = false;
    const second = run(async () => void (started = true), controller.signal);
    // let the first one begin
    await new Promise((r) => setTimeout(r, 0));
    controller.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    release();
    await first;
    await run(async () => {});
    expect(started).toBe(false);
    await expect(run(async () => 1, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});

// ── answers of the API, and what is made of them ────────────────────────────

const column = (key: string, type: ResultColumn["type"], more: Partial<ResultColumn> = {}): ResultColumn => ({
  key, type, kind: "dimension", bucket: null, label: "", options: null, ...more,
});
const measure = (key: string): ResultColumn => column(key, "number", { kind: "measure" });
const answer = (columns: ResultColumn[], rows: ResultRow[], more: Partial<QueryResult> = {}): QueryResult => ({
  columns, rows, labels: {}, truncated: false, scope: "organisation", timezone: "UTC", applied_filters: [], ...more,
});
const texts = (...values: string[]) => values.map((v) => ({ value: v, label: v }));
const COLOUR = column("answers.colour", "choice", { options: texts("Red", "Green", "Blue", "__other__") });
const DAYS = column("submitted_at", "date", { bucket: "day" });
const STATUS = column("status", "status");
const UNIT = column("unit", "unit");
const N = measure("n");

type Agg = Chart["query"]["measures"][number]["agg"];
function chartOf(type: Chart["type"], dimensions: string[], agg: Agg = "count", sort: Chart["query"]["sort"] = []): Chart {
  return {
    schema: "chart/1.0",
    type,
    title: "",
    query: {
      schema: "query/1.0",
      source: { type: "form", form_id: 1 },
      limit: 1000,
      sort,
      filters: null,
      dimensions: dimensions.map((field) => ({ field })),
      measures: [{ name: "n", agg, field: agg === "count" ? null : "answers.nps" }],
    },
  };
}
const plot = (chart: Chart, result: QueryResult) => plotOf(chart, result)!;
const table = (chart: Chart, result: QueryResult) => tableOf(chart, result, plot(chart, result));

test.describe("filling in", () => {
  test("periods, one after another", () => {
    expect(periodsBetween(["2026-02-27", "2026-03-02"], "day")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(periodsBetween(["2026-12-21", "2027-01-04"], "week")).toEqual(["2026-12-21", "2026-12-28", "2027-01-04"]);
    expect(periodsBetween(["2026-11-01", "2027-02-01"], "month")).toEqual(["2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01"]);
    expect(periodsBetween(["2026-10-01", "2027-04-01"], "quarter")).toEqual(["2026-10-01", "2027-01-01", "2027-04-01"]);
    expect(periodsBetween(["2024-01-01", "2026-01-01"], "year")).toEqual(["2024-01-01", "2025-01-01", "2026-01-01"]);
    // too many, not a day, and not the first day of a month
    expect(periodsBetween(["1900-01-01", "2026-01-01"], "day")).toBeNull();
    expect(periodsBetween(["2026-02-30", "2026-03-02"], "day")).toBeNull();
    expect(periodsBetween(["2026-01-01", "2026-02-15"], "month")).toBeNull();
  });

  const days = [{ submitted_at: "2026-03-03", n: 5 }, { submitted_at: "2026-03-01", n: 2 }];

  test("a day without responses is 0 of a count, and a gap of an average", () => {
    const count = plot(chartOf("line", ["submitted_at"]), answer([DAYS, N], days));
    expect(count.categories).toEqual(["2026-03-01", "2026-03-02", "2026-03-03"]);
    expect(table(chartOf("line", ["submitted_at"]), answer([DAYS, N], days)).rows[1]).toEqual({ submitted_at: "2026-03-02", n: 0 });
    const middle = (agg: Agg) => plot(chartOf("line", ["submitted_at"], agg), answer([DAYS, N], days)).series[0].data;
    for (const agg of ["count", "sum"] as const) expect(middle(agg), agg).toEqual([2, 0, 5]);
    for (const agg of ["avg", "min", "max"] as const) expect(middle(agg), agg).toEqual([2, null, 5]);
  });

  test("a cut answer is never filled in, and says so", () => {
    const line = plot(chartOf("line", ["submitted_at"]), answer([DAYS, N], days, { truncated: true }));
    expect(line.categories).toEqual(["2026-03-01", "2026-03-03"]);
    expect(line.notes).toEqual([{ kind: "truncated", shown: 2 }]);
    const bars = plot(chartOf("bar", ["answers.colour"]), answer([COLOUR, N], [{ "answers.colour": "Blue", n: 1 }], { truncated: true }));
    expect(bars.categories).toEqual(["Blue"]);
    // a pair that isn't there may have been cut off: a gap, not 0
    const pairs = [{ "answers.colour": "Red", status: "late", n: 1 }, { "answers.colour": "Blue", status: "submitted", n: 2 }];
    const split = plot(chartOf("bar", ["answers.colour", "status"]), answer([COLOUR, STATUS, N], pairs, { truncated: true }));
    expect(split.series.map((s) => s.data)).toEqual([[null, 2], [1, null]]);
  });

  test("responses without a date aren't on the line, but in its table", () => {
    const result = answer([DAYS, N], [...days, { submitted_at: null, n: 9 }]);
    const line = plot(chartOf("line", ["submitted_at"]), result);
    expect(line.categories).not.toContain(null);
    expect(line.notes).toEqual([{ kind: "undated" }]);
    expect(table(chartOf("line", ["submitted_at"]), result).rows.at(-1)).toEqual({ submitted_at: null, n: 9 });
    // as bars they have one of their own
    expect(plot(chartOf("bar", ["submitted_at"]), result).categories.at(-1)).toBeNull();
  });

  test("options in the form's order, those nobody picked too, no answer last", () => {
    const rows = [
      { "answers.colour": "Blue", n: 3 }, { "answers.colour": "Gone", n: 1 }, { "answers.colour": "Red", n: 2 }, { "answers.colour": null, n: 4 },
    ];
    const bars = plot(chartOf("bar", ["answers.colour"]), answer([COLOUR, N], rows));
    expect(bars.categories).toEqual(["Red", "Green", "Blue", "Gone", "__other__", null]);
    expect(bars.series[0].data).toEqual([2, 0, 3, 1, 0, 4]);
  });

  test("an asked order is kept, with the missing where 0 belongs", () => {
    const rows = [{ "answers.colour": "Blue", n: 3 }, { "answers.colour": "Red", n: 2 }];
    const by = (direction: "asc" | "desc", from: ResultRow[]) =>
      plot(chartOf("bar", ["answers.colour"], "count", [{ by: "n", direction }]), answer([COLOUR, N], from)).categories;
    expect(by("desc", rows)).toEqual(["Blue", "Red", "Green", "__other__"]);
    expect(by("asc", [...rows].reverse())).toEqual(["Green", "__other__", "Red", "Blue"]);
  });

  test("nothing at all is nothing, not a row of zeros", () => {
    const empty = plot(chartOf("bar", ["answers.colour"]), answer([COLOUR, N], []));
    expect([empty.categories, table(chartOf("bar", ["answers.colour"]), answer([COLOUR, N], [])).rows]).toEqual([[], []]);
  });

  test("points nobody gave are 0, between those somebody did", () => {
    const nps = column("answers.nps", "number", { options: [1, 2, 3].map((v) => ({ value: v, label: String(v) })) });
    const bars = plot(chartOf("bar", ["answers.nps"]), answer([nps, N], [{ "answers.nps": 3, n: 1 }, { "answers.nps": 1, n: 7 }]));
    expect(bars.series[0].data).toEqual([7, 0, 1]);
  });

  test("the table has every row, also those that aren't drawn", () => {
    // more branches than are drawn, and more series than there are colours
    const rows = Array.from({ length: 2500 }, (_, i) => ({ unit: i + 1, n: 1 }));
    const chart = chartOf("bar", ["unit"]);
    expect(plot(chart, answer([UNIT, N], rows)).categories).toHaveLength(2000);
    expect(table(chart, answer([UNIT, N], rows))).toEqual({ rows, notes: [] });
    const split = chartOf("bar", ["answers.colour", "unit"]);
    const twelve = Array.from({ length: 12 }, (_, i) => ({ "answers.colour": "Red", unit: i + 1, n: i }));
    const found = table(split, answer([COLOUR, UNIT, N], twelve));
    // four options for each of the twelve, those of nobody too
    expect(found.rows).toHaveLength(48);
    expect(found.rows.slice(0, 12)).toEqual(twelve);
    expect(found.rows[12]).toEqual({ "answers.colour": "Green", unit: 1, n: 0 });
    // cut by the API: said, and nothing filled in
    expect(table(split, answer([COLOUR, UNIT, N], twelve, { truncated: true }))).toEqual({ rows: twelve, notes: [{ kind: "truncated", shown: 12 }] });
  });

  test("thousands of units and employees don't make millions of cells", () => {
    const EMPLOYEE = column("employee", "employee");
    const rows = Array.from({ length: 10_000 }, (_, i) => ({ unit: (i % 2000) + 1, employee: i + 1, n: i }));
    const [chart, result] = [chartOf("bar", ["unit", "employee"]), answer([UNIT, EMPLOYEE, N], rows)];
    const start = performance.now();
    const bars = plot(chart, result);
    const listed = tableOf(chart, result, bars);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(bars.series.map((s) => s.value)).toEqual([9993, 9994, 9995, 9996, 9997, 9998, 9999, 10_000]);
    expect(bars.series[7].data).toHaveLength(2000);
    expect(bars.series[7].data.at(-1)).toBe(9999);
    // the rows there are, and a word about those that aren't
    expect(listed.rows).toBe(rows);
    expect(listed.notes).toEqual([{ kind: "unfilled" }]);
  });

  test("at most eight series, the largest ones", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ "answers.colour": "Red", unit: i + 1, n: i }));
    const bars = plot(chartOf("bar", ["answers.colour", "unit"]), answer([COLOUR, UNIT, N], rows));
    expect(bars.series.map((s) => s.value)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
    expect(bars.notes).toEqual([{ kind: "series", shown: 8, total: 12 }]);
  });
});

test.describe("slices and colours", () => {
  const pie = (values: number[], agg: Agg = "count") =>
    plot(chartOf("pie", ["unit"], agg), answer([UNIT, N], values.map((n, i) => ({ unit: i + 1, n }))));

  test("the smaller slices go together when they can be added up", () => {
    const { slices } = slicesOf(pie([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), true);
    expect(slices).toHaveLength(8);
    expect(slices.at(-1)).toMatchObject({ value: undefined, amount: 1 + 2 + 3 });
    // averages can't be: the largest are drawn, and it says so
    const averages = slicesOf(pie([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "avg"), false);
    expect(averages.slices.map((s) => s.amount)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(averages.notes).toEqual([{ kind: "series", shown: 8, total: 10 }]);
  });

  test("nothing is drawn for 0 or below it", () => {
    const { slices, notes } = slicesOf(pie([0, 5, -3]), true);
    expect(slices.map((s) => s.amount)).toEqual([5]);
    expect(notes).toEqual([{ kind: "negative" }]);
  });

  test("a filter never repaints what is left", () => {
    const all = assignSlots({}, ["a", "b", "c"]);
    expect(all).toEqual({ a: 0, b: 1, c: 2 });
    expect(assignSlots(all, ["c"])).toBe(all);
    expect(assignSlots(all, ["c", "d"])).toEqual({ a: 0, b: 1, c: 2, d: 3 });
    // full: only those no longer drawn give theirs up
    const full = assignSlots({}, ["a", "b", "c", "d", "e", "f", "g", "h"]);
    expect(assignSlots(full, ["b", "z"])).toEqual({ b: 1, z: 0 });
  });
});

// ── what echarts is given ───────────────────────────────────────────────────

const WRITING: Writing = {
  locale: "en",
  words: {
    noAnswer: "No answer",
    none: "None",
    other: "Other answers",
    yes: "Yes",
    no: "No",
    submitted: "On time",
    late: "Late",
    unknown: "Unknown",
    week: (d) => `Week of ${d}`,
    quarter: (q, y) => `Q${q} ${y}`,
  },
};
const context = (more: Partial<ChartContext> = {}): ChartContext => ({
  rtl: false,
  writing: WRITING,
  font: "sans-serif",
  slots: {},
  width: 600,
  height: 300,
  labels: {},
  measureName: () => "Responses",
  restName: "The others",
  colours: { series: ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"], rest: "rest", text: "text", grid: "grid", strongText: "black", surface: "surface" },
  tooltip: (tip) => tip,
  ...more,
});
// echarts' options are read here as plain data
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const draw = (...args: Parameters<typeof drawingOf>) => drawingOf(...args) as { option: any; legend: ReturnType<typeof drawingOf>["legend"] };

test.describe("chart options", () => {
  const EVIL = '<img src=x onerror="alert(1)">{b}{a|x}';
  const units = plot(chartOf("bar", ["unit"]), answer([UNIT, N], [{ unit: 1, n: 3 }, { unit: 2, n: 1 }, { unit: 9, n: 4 }]));

  test("names are only ever text: not a template, a name to look up, or HTML", () => {
    const { option } = draw("bar", units, true, context({ labels: { unit: { "1": EVIL, "2": EVIL } } }));
    expect(JSON.stringify(option)).not.toContain("onerror");
    // two of the same name stay two
    expect(option.xAxis.data).toEqual(["0", "1", "2"]);
    expect(option.xAxis.axisLabel.formatter("0", 0)).toBe(isolate(EVIL));
    const tip: Tip = option.tooltip.formatter([{ dataIndex: 1 }]);
    expect(tip).toEqual({ title: EVIL, rows: [{ colour: "c1", name: "Responses", value: "1" }] });
    // an id whose name didn't come isn't shown as a number
    expect(option.tooltip.formatter([{ dataIndex: 2 }]).title).toBe("Unknown");
  });

  test("Arabic turns the axes around", () => {
    const { option: english } = draw("bar", units, true, context());
    const { option: arabic } = draw("bar", units, true, context({ rtl: true }));
    expect([english.xAxis.inverse, english.yAxis.position]).toEqual([false, "left"]);
    expect([arabic.xAxis.inverse, arabic.yAxis.position]).toEqual([true, "right"]);
    // and the bars of one category with them
    const rows = [{ unit: 1, status: "late", n: 1 }, { unit: 1, status: "submitted", n: 2 }];
    const split = plot(chartOf("bar", ["unit", "status"]), answer([UNIT, STATUS, N], rows));
    const { option, legend } = draw("bar", split, true, context({ rtl: true }));
    expect(option.series.map((s: { id: string }) => s.id)).toEqual(["=late", "=submitted"]);
    expect(legend.map((l) => l.key)).toEqual(["=submitted", "=late"]);
  });

  test("names that don't fit side by side are slanted, not left out", () => {
    const label = (width: number) => draw("bar", units, true, context({ width })).option.xAxis.axisLabel;
    expect(label(600)).toMatchObject({ interval: 0, rotate: 0 });
    expect(label(160)).toMatchObject({ interval: 0, rotate: 45 });
  });

  test("one series has the first colour and no legend; more have both", () => {
    const single = draw("bar", units, true, context({ slots: { n: 5 } }));
    expect(single.legend).toEqual([]);
    expect(single.option.series[0].itemStyle.color).toBe("c1");
    const rows = [{ submitted_at: "2026-01-01", status: "late", n: 1 }, { submitted_at: "2026-01-03", status: "submitted", n: 2 }];
    const split = plot(chartOf("line", ["submitted_at", "status"]), answer([DAYS, STATUS, N], rows));
    const { option, legend } = draw("line", split, true, context({ slots: { "=submitted": 0, "=late": 1 } }));
    expect(legend).toEqual([{ key: "=submitted", name: "On time", slot: 0 }, { key: "=late", name: "Late", slot: 1 }]);
    expect(option.series.map((s: { lineStyle: { color: string } }) => s.lineStyle.color)).toEqual(["c1", "c2"]);
    expect(option.series[0].data.map((d: { value: number }) => d.value)).toEqual([0, 0, 2]);
  });

  test("a gap stays a gap, and a point between two is still seen", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({
      submitted_at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      n: i === 10 || i === 12 ? null : i,
    }));
    const { option } = draw("line", plot(chartOf("line", ["submitted_at"], "avg"), answer([DAYS, N], rows)), false, context());
    const [series] = option.series;
    expect(series.connectNulls).toBe(false);
    expect(series.data[10]).toBeNull();
    expect([9, 11, 30].map((i) => series.data[i].symbol)).toEqual(["none", "circle", "none"]);
  });

  test("a pie says shares of what adds up, and only the amount of what doesn't", () => {
    const pie = plot(chartOf("pie", ["answers.colour"]), answer([COLOUR, N], [{ "answers.colour": "Red", n: 1 }, { "answers.colour": "__other__", n: 3 }]));
    const { option, legend } = draw("pie", pie, true, context({ slots: { "=Red": 0, "=__other__": 1 } }));
    expect(legend.map((l) => l.name)).toEqual(["Red", "Other answers"]);
    expect(option.series[0].data.map((d: { name: string }) => d.name)).toEqual(["0", "1"]);
    expect(option.tooltip.formatter({ dataIndex: 1 }).rows[0].value).toBe("3 (75%)");
    expect(draw("pie", pie, false, context()).option.tooltip.formatter({ dataIndex: 1 }).rows[0].value).toBe("3");
  });
});

test.describe("values as text", () => {
  test("periods, in the day they are", () => {
    expect(periodText("2026-03-01", "day", WRITING)).toBe("Mar 1, 2026");
    expect(periodText("2026-03-01", "day", WRITING, { year: false })).toBe("Mar 1");
    expect(periodText("2026-03-02", "week", WRITING)).toBe("Week of Mar 2, 2026");
    expect(periodText("2026-03-01", "month", WRITING)).toBe("Mar 2026");
    expect(periodText("2026-10-01", "quarter", WRITING)).toBe("Q4 2026");
    expect(periodText("2026-01-01", "year", WRITING)).toBe("2026");
  });

  test("Arabic keeps Latin digits", () => {
    const arabic = { ...WRITING, locale: "ar-u-nu-latn" };
    expect(periodText("2026-03-01", "day", arabic)).toMatch(/2026/);
    expect(compactNumber(1284, arabic.locale)).toBe("1,284");
    expect(compactNumber(12900, arabic.locale)).toMatch(/12\.9/);
  });

  test("no value, and what people typed", () => {
    expect(valueText(null, COLOUR, undefined, WRITING)).toBe("No answer");
    expect(valueText(null, column("branch", "branch"), undefined, WRITING)).toBe("None");
    expect(valueText("__other__", COLOUR, undefined, WRITING)).toBe("Other answers");
    expect(valueText(false, column("answers.ok", "boolean"), undefined, WRITING)).toBe("No");
    expect(valueText(null, N, undefined, WRITING)).toBe("–");
    expect(valueText(7, UNIT, { "7": "North" }, WRITING)).toBe("North");
  });
});

// ── the editor ──────────────────────────────────────────────────────────────

const field = (name: string, type: SourceField["type"], more: Partial<SourceField> = {}): SourceField => ({
  field: name, label: name, type, dimension: true, measure: false, multiple: false, options: null, question_type: null, ...more,
});
const FIELDS: SourceField[] = [
  field("submitted_at", "date"),
  field("unit", "unit"),
  field("branch", "branch"),
  field("employee", "employee"),
  field("status", "status"),
  field("score", "number", { dimension: false, measure: true }),
  field("answers.tags", "choice", { multiple: true, options: texts("A", "B") }),
  field("answers.colour", "choice", { options: texts("Red", "Blue") }),
  field("answers.city", "choice", { question_type: "lookup" }),
  field("answers.ok", "boolean"),
  field("answers.nps", "number", { measure: true, options: [0, 1, 2].map((v) => ({ value: v, label: String(v) })) }),
  field("answers.spent", "number", { dimension: false, measure: true }),
];
const SOURCE: FormSource = { form_id: 1, name: "F", fields: FIELDS };

test.describe("chart settings", () => {
  test("every type starts as something the API takes", () => {
    // a form without questions too
    for (const source of [SOURCE, { ...SOURCE, fields: FIELDS.slice(0, 5) }]) {
      for (const type of ["bar", "line", "pie", "kpi", "table"] as const) {
        expect(chartProblem(newChart(source, type), source), type).toBeNull();
      }
    }
  });

  test("from any type to any other", () => {
    const table = withQuery(newChart(SOURCE, "table"), {
      dimensions: [{ field: "answers.tags" }, { field: "submitted_at", bucket: "week" }, { field: "unit" }],
      measures: [{ name: "m1", agg: "count" }, { name: "m2", agg: "avg", field: "answers.nps" }],
      sort: [{ by: "m2", direction: "desc" }, { by: "unit", direction: "asc" }],
    });
    for (const type of ["bar", "line", "pie", "kpi"] as const) expect(chartProblem(withType(table, type, SOURCE), SOURCE), type).toBeNull();
    // the date it had comes first on a line, with its period
    const line = withType(table, "line", SOURCE).query;
    expect(line.dimensions).toEqual([{ field: "submitted_at", bucket: "week" }, { field: "answers.tags" }]);
    // the order by what is gone goes too
    expect(line.sort).toEqual([]);
    // several answers can't be slices
    expect(withType(table, "pie", SOURCE).query.dimensions).toEqual([{ field: "submitted_at", bucket: "week" }]);
  });

  test("what the API would refuse is said first", () => {
    const bar = newChart(SOURCE, "bar");
    const problem = (change: Partial<Chart["query"]>, type: Chart["type"] = "bar") => chartProblem(withQuery({ ...bar, type }, change), SOURCE);
    expect(problem({ dimensions: [] })).toBe("dimensionMissing");
    expect(problem({ dimensions: [{ field: "answers.gone" }] })).toBe("unknownField");
    expect(problem({ dimensions: [{ field: "score" }] })).toBe("unknownField");
    expect(problem({ dimensions: [{ field: "unit" }, { field: "unit" }] })).toBe("sameDimension");
    expect(problem({ dimensions: [{ field: "unit" }] }, "line")).toBe("lineNeedsDate");
    expect(problem({ dimensions: [{ field: "answers.tags" }] }, "pie")).toBe("pieMultiple");
    expect(problem({ measures: [{ name: "m1", agg: "sum" }] })).toBe("measureField");
    expect(problem({ measures: [{ name: "m1", agg: "sum", field: "answers.colour" }] })).toBe("unknownField");
    const two = [{ name: "m1", agg: "count" as const }, { name: "m2", agg: "count" as const }];
    expect(problem({ measures: two, dimensions: [{ field: "unit" }] })).toBeNull();
    expect(problem({ measures: two, dimensions: [{ field: "unit" }, { field: "status" }] })).toBe("oneMeasure");
    expect(problem({ limit: 0 })).toBe("limit");
    expect(problem({ limit: 10_001 })).toBe("limit");
  });

  test("another type puts a limit right that has no place to be corrected", () => {
    const bar = newChart(SOURCE, "bar");
    for (const limit of [0, 1.5, 10_001]) expect(withType(withQuery(bar, { limit }), "kpi", SOURCE).query.limit, String(limit)).toBe(1000);
    expect(withType(withQuery(bar, { limit: 25 }), "kpi", SOURCE).query.limit).toBe(25);
  });

  test("a stored count of any field the form has can be edited", () => {
    const of = (field: string, agg: Agg = "count") =>
      chartProblem(withQuery(newChart(SOURCE, "kpi"), { measures: [{ name: "m1", agg, field }] }), SOURCE);
    for (const field of ["unit", "score", "submitted_at", "answers.colour"]) expect(of(field), field).toBeNull();
    expect(of("answers.gone")).toBe("unknownField");
    expect(of("unit", "sum")).toBe("unknownField");
  });

  test("another aggregate keeps the field while it fits", () => {
    expect(withAggregate(SOURCE, { name: "m1", agg: "avg", field: "answers.spent" }, "max")).toEqual({ name: "m1", agg: "max", field: "answers.spent" });
    expect(withAggregate(SOURCE, { name: "m1", agg: "count", field: "answers.colour" }, "avg").field).toBe("score");
    expect(withAggregate(SOURCE, { name: "m1", agg: "avg", field: "score" }, "count").field).toBeNull();
  });
});

test.describe("filter rows", () => {
  const of = (name: string) => FIELDS.find((f) => f.field === name)!;
  const rows: FilterRow[] = [
    { kind: "condition", field: "answers.tags", op: "any_of", value: ["A"] },
    { kind: "condition", field: "answers.colour", op: "none_of", value: ["Red", "Blue"] },
    { kind: "condition", field: "answers.nps", op: ">=", value: 1 },
    { kind: "condition", field: "submitted_at", op: "<=", value: "2026-03-01" },
    { kind: "condition", field: "answers.ok", op: "==", value: false },
    { kind: "condition", field: "unit", op: "any_of", value: [3, 4] },
    { kind: "condition", field: "answers.city", op: "not_empty", value: null },
  ];

  test("rows, to a rule, to the same rows", () => {
    const rule = rowsToRule(rows);
    expect(() => validateRule(rule)).not.toThrow();
    expect(ruleToRows(rule, FIELDS)).toEqual(rows);
    for (const row of rows) expect(isComplete(row, row.kind === "condition" ? of(row.field) : undefined)).toBe(true);
    expect(rowsToRule([])).toBeNull();
    expect(ruleToRows(null, FIELDS)).toEqual([]);
  });

  test("a rule the rows can't show is kept, and says the same after an edit", () => {
    const either: Rule = { or: [{ "==": [{ var: "status" }, "late"] }, { "<": [{ var: "answers.nps" }, 1] }] };
    const gone: Rule = { "==": [{ var: "answers.gone" }, "x"] };
    const stored: Rule = { and: [either, { ">": [{ var: "answers.nps" }, 0] }, gone] };
    const shown = ruleToRows(stored, FIELDS);
    expect(shown.map((r) => r.kind)).toEqual(["kept", "condition", "kept"]);
    expect(rowsToRule(shown)).toEqual(stored);
    // alone, it is the rule it was
    expect(rowsToRule(ruleToRows(either, FIELDS))).toEqual(either);
    // turned around, with a default, an operator of its own, a value of the wrong type: none is guessed at
    const odd: Rule[] = [
      { "<": [1, { var: "answers.nps" }] },
      { ">": [{ var: ["answers.nps", 0] }, 1] },
      { in: [{ var: "answers.colour" }, ["Red"]] },
      { "==": [{ var: "answers.nps" }, "1"] },
      { "==": [{ var: "answers.tags" }, "A"] },
      { any_of: [{ var: "answers.city" }, ["X1"]] },
      true,
    ];
    for (const rule of odd) expect(ruleToRows(rule, FIELDS), JSON.stringify(rule)).toEqual([{ kind: "kept", rule }]);
  });

  test("'is A' is shown as 'is any of A', and means the same, answered or not", () => {
    for (const op of ["==", "!="] as const) {
      const stored: Rule = { [op]: [{ var: "answers.colour" }, "Red"] };
      const [row] = ruleToRows(stored, FIELDS);
      expect(row).toEqual({ kind: "condition", field: "answers.colour", op: op === "==" ? "any_of" : "none_of", value: ["Red"] });
      for (const value of ["Red", "Blue", null]) {
        const data = { answers: { colour: value } };
        expect(evaluateRule(rowsToRule([row]), data)).toBe(evaluateRule(stored, data));
      }
    }
  });

  test("a row still being filled in isn't whole", () => {
    expect(isComplete({ kind: "condition", field: "unit", op: "any_of", value: [] }, of("unit"))).toBe(false);
    expect(isComplete({ kind: "condition", field: "answers.nps", op: "<", value: null }, of("answers.nps"))).toBe(false);
    expect(isComplete({ kind: "condition", field: "submitted_at", op: ">=", value: "2026-02-31" }, of("submitted_at"))).toBe(false);
    expect(isComplete({ kind: "condition", field: "answers.gone", op: "empty", value: null }, undefined)).toBe(false);
    // a lookup's values can't be offered, and a response always has a date
    expect(operatorsFor(of("answers.city"))).toEqual(["empty", "not_empty"]);
    expect(operatorsFor(of("submitted_at"))).toEqual([">=", "<="]);
  });
});

// ── the filters in the address ──────────────────────────────────────────────

test.describe("filters in the address", () => {
  const dims = ["submitted_at", "unit", "status", "answers.colour", "answers.nps", "answers.ok"];
  const read = (query: string) => readFilters(new URLSearchParams(query), dims);

  test("there and back", () => {
    const state = read("unit=3&unit=5&submitted_at=2026-01-01..2026-02-01&answers.colour=Red%2C+dark&answers.nps=2&answers.ok=false&tab=x");
    expect(state.unit.values).toEqual(["3", "5"]);
    expect(state["answers.colour"].values).toEqual(["Red, dark"]);
    const text = writeFilters("?tab=x", dims, state);
    expect(read(text)).toEqual(state);
    expect(new URLSearchParams(text).get("tab")).toBe("x");
    expect(writeFilters("?unit=3", dims, {})).toBe("");
    // as the API takes them: ids and points are numbers
    expect(toRequest(state, dims, FIELDS)).toEqual([
      { dimension: "submitted_at", from: "2026-01-01", to: "2026-02-01" },
      { dimension: "unit", values: [3, 5] },
      { dimension: "answers.colour", values: ["Red, dark"] },
      { dimension: "answers.nps", values: [2] },
      { dimension: "answers.ok", values: [false] },
    ]);
  });

  test("what the address can't mean is left out", () => {
    expect(read("unit=0&unit=-1&unit=1.5&unit=99999999999&unit=x&status=expired&answers.colour=")).toEqual({});
    expect(read("submitted_at=2026-02-30..x")).toEqual({});
    expect(read("submitted_at=..2026-02-01").submitted_at).toEqual({ from: "", to: "2026-02-01", values: [] });
    // a filter the dashboard doesn't have
    expect(read("employee=4")).toEqual({});
    // no more than the API takes, each once
    const many = Array.from({ length: 300 }, (_, i) => `unit=${i + 1}&unit=${i + 1}`).join("&");
    expect(read(many).unit.values).toHaveLength(200);
    expect(toRequest(read("submitted_at=2026-01-01.."), dims, FIELDS)).toEqual([{ dimension: "submitted_at", from: "2026-01-01" }]);
    // never an empty list
    expect(toRequest({ unit: { from: "", to: "", values: [] } }, dims, FIELDS)).toEqual([]);
  });

  test("dates that can't be asked for", () => {
    const range = (from: string, to: string) => rangeProblem({ submitted_at: { from, to, values: [] } });
    expect(range("2026-02-01", "2026-01-01")).toBe("order");
    expect(range("2026-01-01", "2026-01-01")).toBeNull();
    // a year being typed
    expect(range("0202-01-01", "")).toBe("reach");
    expect(rangeProblem({})).toBeNull();
  });

  test("says which filters a chart doesn't follow", () => {
    const state = read("unit=1&status=late&answers.nps=2");
    expect(activeOf(state, dims)).toEqual(["unit", "status", "answers.nps"]);
    // a form without the question isn't sent a guess of what "2" is, and the chart says so
    expect(toRequest(state, dims, FIELDS.slice(0, 5)).map((f) => f.dimension)).toEqual(["unit", "status"]);
    expect(notApplied(activeOf(state, dims), ["unit", "status"])).toEqual(["answers.nps"]);
  });

  test("the branches to pick are those of the answer, by name, without the nameless", () => {
    expect(placesQuery(7, "branch")).toMatchObject({ source: { form_id: 7 }, dimensions: [{ field: "branch" }], filters: null });
    const names = { branch: { "1": "South", "2": "North", "9": "Not in a row" } };
    const rows = [{ branch: 1, n: 4 }, { branch: 2, n: 1 }, { branch: 3, n: 1 }, { branch: null, n: 2 }];
    const found = placesOf(answer([column("branch", "branch"), N], rows, { labels: names }), "branch");
    expect(found).toEqual([{ id: 1, name: "South" }, { id: 2, name: "North" }]);
    expect(mergeChoices([found, [{ id: 2, name: "North" }, { id: 5, name: "East" }]]).map((o) => o.name)).toEqual(["East", "North", "South"]);
    expect(placesOf(answer([], []), "unit")).toEqual([]);
  });

  test("a question of two forms has the options of both", () => {
    const other = { ...SOURCE, form_id: 2, fields: [field("answers.colour", "choice", { options: texts("Blue", "Green") })] };
    expect(mergeFields([SOURCE, other])["answers.colour"].options!.map((o) => o.value)).toEqual(["Red", "Blue", "Green"]);
  });
});
