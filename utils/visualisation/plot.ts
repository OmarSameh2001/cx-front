import type { Bucket, Chart, QueryResult, ResultColumn, ResultRow, Value } from "@/dto/visualisation/dashboard";
import { OTHER, dayOf } from "./format";

// From the rows of an answer to what a chart draws (T3.8.6): the categories
// in order, the missing ones filled in, and a line of numbers per series.

/** Of the palette: a ninth series would need a colour that looks like another. */
export const MAX_SERIES = 8;
/** Of a heatmap's rows, which are told apart by their names. */
export const MAX_ROWS = 30;
// more marks than this can't be told apart, and slow the page
export const MAX_CATEGORIES = 2000;
// with the rows filled in; the API gives no more than this either
const MAX_TABLE_ROWS = 10_000;

export type PlotNote =
  // the query's limit cut the answer: nothing was filled in
  | { kind: "truncated"; shown: number }
  // days a line can't place: the question wasn't answered
  | { kind: "undated" }
  // the periods between the first and the last are too many to add
  | { kind: "gaps" }
  // so are the pairs without responses, in a table
  | { kind: "unfilled" }
  | { kind: "series"; shown: number; total: number }
  | { kind: "categories"; shown: number; total: number }
  | { kind: "negative" }
  // of a map: units without a place; of a scatter: points without one of the numbers
  | { kind: "noPlace"; count: number }
  | { kind: "noPoint"; count: number };

export interface PlotSeries {
  // of the value that splits the chart, or the measure's name: the same after a filter
  key: string;
  value: Value | undefined;
  measure: ResultColumn;
  data: (number | null)[];
}

export interface Plot {
  category: ResultColumn | null;
  split: ResultColumn | null;
  measures: ResultColumn[];
  categories: Value[];
  series: PlotSeries[];
  // of the table, which leaves nothing out: every category, and every value that splits them
  listed: Value[];
  splits: (Value | undefined)[];
  notes: PlotNote[];
}

/** A value as a key: 1 and "1" are the same option, null is its own. */
export const keyOf = (value: Value): string => (value === null ? "null" : `=${String(value)}`);

const asNumber = (value: Value | undefined): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function nextPeriod(at: Date, bucket: Bucket): Date {
  const [y, m, d] = [at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()];
  switch (bucket) {
    case "day": return new Date(Date.UTC(y, m, d + 1));
    case "week": return new Date(Date.UTC(y, m, d + 7));
    case "month": return new Date(Date.UTC(y, m + 1, 1));
    case "quarter": return new Date(Date.UTC(y, m + 3, 1));
    case "year": return new Date(Date.UTC(y + 1, 0, 1));
  }
}

/**
 * Every period from the first of these days to the last, in time order; null
 * when there would be more than `most`, or a day isn't the start of a period.
 */
export function periodsBetween(days: string[], bucket: Bucket, most = MAX_CATEGORIES): string[] | null {
  const sorted = [...days].sort();
  const last = sorted[sorted.length - 1];
  let at = dayOf(sorted[0]);
  if (!at || !dayOf(last)) return null;
  const out: string[] = [];
  for (let day = sorted[0]; day <= last; day = at.toISOString().slice(0, 10)) {
    if (out.length === most) return null;
    out.push(day);
    at = nextPeriod(at, bucket);
  }
  const found = new Set(out);
  return sorted.every((d) => found.has(d)) ? out : null;
}

/** What people typed, then no answer, at the end whatever the order. */
function tailLast(values: Value[]): Value[] {
  const isTail = (v: Value) => v === null || v === OTHER;
  return [...values.filter((v) => !isTail(v)), ...values.filter((v) => v === OTHER), ...values.filter((v) => v === null)];
}

const distinct = (values: Value[]): Value[] => [...new Map(values.map((v) => [keyOf(v), v])).values()];

const keysOf = (values: Value[]): Set<string> => new Set(values.map(keyOf));

/** Every value a column can have, when that is known. */
function domainOf(column: ResultColumn): Value[] | null {
  if (column.options && column.options.length > 0) return column.options.map((o) => o.value);
  if (column.type === "boolean") return [true, false];
  if (column.type === "status") return ["submitted", "late"];
  return null;
}

/** The categories in the order they are drawn, with the missing ones. */
function categoriesOf(chart: Chart, column: ResultColumn, result: QueryResult, notes: PlotNote[]): Value[] {
  const line = chart.type === "line";
  const sort = chart.query.sort[0];
  const byMeasure = sort !== undefined && chart.query.measures.some((m) => m.name === sort.by);
  const descending = sort?.direction === "desc" && sort.by === column.key;
  let values = distinct(result.rows.map((r) => r[column.key] ?? null));

  if (column.type === "date") {
    if (line && values.includes(null)) {
      notes.push({ kind: "undated" });
      values = values.filter((v) => v !== null);
    }
    // time runs one way on a line, however the rows were chosen
    if (byMeasure && !line) return values;
    const hasNull = values.includes(null);
    let days = values.filter((v) => v !== null).map(String).sort();
    if (!result.truncated && days.length > 1) {
      const all = periodsBetween(days, column.bucket ?? "day");
      if (all) days = all;
      else notes.push({ kind: "gaps" });
    }
    if (descending && !line) days.reverse();
    return hasNull ? [...days, null] : days;
  }

  const domain = domainOf(column);
  if (!domain) return byMeasure ? values : tailLast(values);
  const present = keysOf(values);
  const missing = result.truncated ? [] : domain.filter((v) => !present.has(keyOf(v)));
  if (byMeasure) return sort.direction === "asc" ? [...missing, ...values] : [...values, ...missing];
  const shown = keysOf([...values, ...missing]);
  const known = (descending ? [...domain].reverse() : domain).filter((v) => shown.has(keyOf(v)));
  const offered = keysOf(domain);
  // values no option has now: offered by an older version of the form
  return tailLast([...known, ...values.filter((v) => !offered.has(keyOf(v)))]);
}

/** The values that split the chart, in order: only those there are. */
function splitsOf(column: ResultColumn, result: QueryResult): Value[] {
  const values = distinct(result.rows.map((r) => r[column.key] ?? null));
  if (column.type === "date") return [...values.filter((v) => v !== null).sort(), ...values.filter((v) => v === null)];
  const domain = domainOf(column);
  if (!domain) return tailLast(values);
  const [present, offered] = [keysOf(values), keysOf(domain)];
  return tailLast([...domain.filter((v) => present.has(keyOf(v))), ...values.filter((v) => !offered.has(keyOf(v)))]);
}

/** No response counts as 0; there is no average, lowest or highest of nothing. */
function missingOf(chart: Chart, result: QueryResult, measure: ResultColumn): number | null {
  const agg = chart.query.measures.find((m) => m.name === measure.key)?.agg;
  return !result.truncated && (agg === "count" || agg === "sum") ? 0 : null;
}

/** Null for a table, whose rows are shown as they came, and for a KPI. */
export function plotOf(chart: Chart, result: QueryResult): Plot | null {
  if (chart.type === "table" || chart.type === "kpi") return null;
  const dimensions = result.columns.filter((c) => c.kind === "dimension");
  const measures = result.columns.filter((c) => c.kind === "measure");
  const [category = null, split = null] = dimensions;
  const notes: PlotNote[] = [];
  if (result.truncated) notes.push({ kind: "truncated", shown: result.rows.length });
  if (!category || measures.length === 0) {
    return { category: null, split: null, measures, categories: [], series: [], listed: [], splits: [], notes };
  }

  const all = result.rows.length === 0 ? [] : categoriesOf(chart, category, result, notes);
  // the table also has what a line has no place for
  const listed = notes.some((n) => n.kind === "undated") ? [...all, null] : all;
  const categories = all.slice(0, MAX_CATEGORIES);
  if (all.length > MAX_CATEGORIES) notes.push({ kind: "categories", shown: MAX_CATEGORIES, total: all.length });
  const splits = split ? splitsOf(split, result) : [undefined];

  // By series, only the rows there are: every pair of a category and a series
  // would be millions of cells, most of them empty.
  const place = new Map(categories.map((c, i) => [keyOf(c), i]));
  const found = new Map<string, { weight: number; cells: [number, number | null][] }>();
  const keyFor = (value: Value | undefined, measure: ResultColumn) => {
    if (value === undefined) return measure.key;
    return measures.length > 1 ? `${keyOf(value)}|${measure.key}` : keyOf(value);
  };
  for (const row of result.rows) {
    const at = place.get(keyOf(row[category.key] ?? null));
    if (at === undefined) continue;
    for (const measure of measures) {
      const key = keyFor(split ? (row[split.key] ?? null) : undefined, measure);
      const one = found.get(key) ?? { weight: 0, cells: [] };
      const amount = asNumber(row[measure.key]);
      one.weight += Math.abs(amount ?? 0);
      one.cells.push([at, amount]);
      found.set(key, one);
    }
  }
  let candidates = splits.flatMap((value) => measures.map((measure) => ({ key: keyFor(value, measure), value, measure })));
  const most = chart.type === "heatmap" ? MAX_ROWS : MAX_SERIES;
  if (candidates.length > most) {
    const weightOf = (s: { key: string }) => found.get(s.key)?.weight ?? 0;
    const largest = new Set([...candidates].sort((a, b) => weightOf(b) - weightOf(a)).slice(0, most).map((s) => s.key));
    notes.push({ kind: "series", shown: most, total: candidates.length });
    candidates = candidates.filter((s) => largest.has(s.key));
  }
  const series = candidates.map((s) => {
    const data = new Array<number | null>(categories.length).fill(missingOf(chart, result, s.measure));
    for (const [at, amount] of found.get(s.key)?.cells ?? []) data[at] = amount;
    return { ...s, data };
  });
  return { category, split, measures, categories, series, listed, splits, notes };
}

/**
 * The chart's numbers as a table: every row there is, and the missing ones
 * filled in as on the chart. When those would be too many, only the rows
 * there are, and it says so.
 */
export function tableOf(chart: Chart, result: QueryResult, plot: Plot): { rows: ResultRow[]; notes: PlotNote[] } {
  const notes = plot.notes.filter((n) => n.kind === "truncated" || n.kind === "gaps");
  const { category, split, measures, listed, splits } = plot;
  if (!category) return { rows: result.rows, notes };
  if (listed.length * splits.length > MAX_TABLE_ROWS) return { rows: result.rows, notes: [...notes, { kind: "unfilled" }] };
  const cell = (c: Value, s: Value | undefined) => `${keyOf(c)}|${s === undefined ? "" : keyOf(s)}`;
  const found = new Map(result.rows.map((r) => [cell(r[category.key] ?? null, split ? (r[split.key] ?? null) : undefined), r]));
  const empty = Object.fromEntries(measures.map((m) => [m.key, missingOf(chart, result, m)]));
  const rows = listed.flatMap((c) =>
    splits.map((s) => ({ ...empty, [category.key]: c, ...(split ? { [split.key]: s ?? null } : {}), ...found.get(cell(c, s)) })),
  );
  return { rows, notes };
}

export interface Slice {
  key: string;
  // undefined: the smaller ones together
  value: Value | undefined;
  amount: number;
}

/** A pie's slices: at most eight, the smaller ones together when they can be added up. */
export function slicesOf(plot: Plot, canAdd: boolean): { slices: Slice[]; notes: PlotNote[] } {
  const data = plot.series[0]?.data ?? [];
  const notes: PlotNote[] = [];
  if (data.some((n) => n !== null && n < 0)) notes.push({ kind: "negative" });
  const all: Slice[] = plot.categories
    .map((value, i) => ({ key: keyOf(value), value, amount: data[i] ?? 0 }))
    .filter((s) => s.amount > 0);
  if (all.length <= MAX_SERIES) return { slices: all, notes };
  const bySize = [...all].sort((a, b) => b.amount - a.amount);
  const kept = new Set(bySize.slice(0, canAdd ? MAX_SERIES - 1 : MAX_SERIES).map((s) => s.key));
  const slices = all.filter((s) => kept.has(s.key));
  if (canAdd) {
    const rest = all.filter((s) => !kept.has(s.key)).reduce((total, s) => total + s.amount, 0);
    slices.push({ key: "rest", value: undefined, amount: rest });
  } else {
    notes.push({ kind: "series", shown: MAX_SERIES, total: all.length });
  }
  return { slices, notes };
}

/**
 * Which colour of the palette each key has. One that has a colour keeps it,
 * so a filter never repaints what is left. The same object back when nothing
 * changes.
 */
export function assignSlots(before: Record<string, number>, keys: string[], slots = MAX_SERIES): Record<string, number> {
  const fresh = keys.filter((k) => !(k in before));
  if (fresh.length === 0) return before;
  let next = { ...before };
  // full: colours of what isn't on the chart now are free again
  if (Object.keys(next).length + fresh.length > slots) {
    next = Object.fromEntries(Object.entries(next).filter(([k]) => keys.includes(k)));
  }
  const taken = new Set(Object.values(next));
  for (const key of fresh) {
    let slot = 0;
    while (slot < slots - 1 && taken.has(slot)) slot += 1;
    taken.add(slot);
    next[key] = slot;
  }
  return next;
}

// ── what only one kind of chart draws (T4.7.2, T4.7.3) ───────────────────────

export interface Nps {
  score: number;
  promoters: number;
  passives: number;
  detractors: number;
  answers: number;
}

/** From how many gave each point: 9 and 10 promote, 0 to 6 detract. Null without an answer. */
export function npsOf(chart: Chart, result: QueryResult): Nps | null {
  const [dimension, measure] = [chart.query.dimensions[0]?.field, chart.query.measures[0]?.name];
  const sum = (from: number, to: number) =>
    result.rows.reduce((total, r) => {
      const point = r[dimension];
      return typeof point === "number" && point >= from && point <= to ? total + (asNumber(r[measure]) ?? 0) : total;
    }, 0);
  const [detractors, passives, promoters] = [sum(0, 6), sum(7, 8), sum(9, 10)];
  const answers = detractors + passives + promoters;
  return answers === 0 ? null : { score: Math.round(((promoters - detractors) / answers) * 100), promoters, passives, detractors, answers };
}

export interface FunnelStep {
  // of the value, or the number's name
  value: Value | undefined;
  measure: ResultColumn;
  amount: number;
}

const MAX_STEPS = 20;

/** A funnel's steps in order: a value each, or a number each. */
export function stepsOf(result: QueryResult, plot: Plot): { steps: FunnelStep[]; notes: PlotNote[] } {
  const { category, measures } = plot;
  if (!category) {
    return { steps: measures.map((measure) => ({ value: undefined, measure, amount: asNumber(result.rows[0]?.[measure.key]) ?? 0 })), notes: plot.notes };
  }
  const all = plot.categories.map((value, i) => ({ value, measure: measures[0], amount: plot.series[0]?.data[i] ?? 0 }));
  const cut = all.length > MAX_STEPS ? [{ kind: "categories" as const, shown: MAX_STEPS, total: all.length }] : [];
  return { steps: all.slice(0, MAX_STEPS), notes: [...plot.notes.filter((n) => n.kind !== "categories"), ...cut] };
}

export interface Point {
  value: Value;
  x: number;
  y: number;
}

/** A scatter's points: a value each, at its two numbers. */
export function pointsOf(chart: Chart, result: QueryResult): { points: Point[]; notes: PlotNote[] } {
  const [dimension, [x, y]] = [chart.query.dimensions[0].field, chart.query.measures.map((m) => m.name)];
  const points = result.rows.flatMap((r) => {
    const at = [asNumber(r[x]), asNumber(r[y])];
    return at[0] === null || at[1] === null ? [] : [{ value: r[dimension] ?? null, x: at[0], y: at[1] }];
  });
  const notes: PlotNote[] = result.truncated ? [{ kind: "truncated", shown: result.rows.length }] : [];
  const without = result.rows.length - points.length;
  return { points, notes: without > 0 ? [...notes, { kind: "noPoint", count: without }] : notes };
}

export interface Spot {
  value: Value;
  longitude: number;
  latitude: number;
  amount: number;
}

/** A map's spots, the largest first so that a smaller one isn't under it. */
export function spotsOf(chart: Chart, result: QueryResult): { spots: Spot[]; notes: PlotNote[] } {
  const [dimension, measure] = [chart.query.dimensions[0].field, chart.query.measures[0].name];
  let [noPlace, noPoint] = [0, 0];
  const spots = result.rows.flatMap((r) => {
    const [value, amount] = [r[dimension] ?? null, asNumber(r[measure])];
    const place = value === null ? undefined : result.places?.[String(value)];
    if (!place) noPlace += 1;
    else if (amount === null) noPoint += 1;
    return place && amount !== null ? [{ value, ...place, amount }] : [];
  });
  const notes: PlotNote[] = result.truncated ? [{ kind: "truncated", shown: result.rows.length }] : [];
  if (noPlace > 0) notes.push({ kind: "noPlace", count: noPlace });
  if (noPoint > 0) notes.push({ kind: "noPoint", count: noPoint });
  return { spots: spots.sort((a, b) => b.amount - a.amount), notes };
}
