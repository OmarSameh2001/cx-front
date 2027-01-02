import type {
  Aggregate, Chart, ChartType, Dimension, FormSource, Measure, SourceField,
} from "@/dto/visualisation/dashboard";
import { isShared, sourceOf } from "./source";

// Edits of a stored chart (T3.8.8). What the editor has no control for (a
// label, a second sort) stays as it was stored until its part is changed.

export const CHART_TYPES: ChartType[] = [
  "bar", "stacked_bar", "line", "pie", "kpi", "table", "nps", "funnel", "heatmap", "scatter", "map",
];
export const AGGREGATES = ["count", "sum", "avg", "min", "max"] as const satisfies Aggregate[];
export const TITLE_MAX = 120;
export const LIMIT_MAX = 10_000;
export const DEFAULT_LIMIT = 1000;
const TABLE_DIMENSIONS = 5;
const TABLE_MEASURES = 10;
const FUNNEL_STEPS = 10;
// 0 to 10 and no answer: an NPS with a point cut off would be another number
const NPS_ROWS = 12;

/** How many dimensions a type takes: at least, at most. */
export function dimensionRange(type: ChartType): [number, number] {
  switch (type) {
    case "kpi": return [0, 0];
    case "pie": return [1, 1];
    case "table": return [0, TABLE_DIMENSIONS];
    case "stacked_bar": case "heatmap": return [2, 2];
    case "nps": case "scatter": case "map": return [1, 1];
    // a step per value, or per number
    case "funnel": return [0, 1];
    default: return [1, 2];
  }
}

/** How many numbers a type takes, with so many dimensions: at least, at most the editor offers. */
export function measureRange(type: ChartType, dimensions: number): [number, number] {
  if (type === "table") return [1, TABLE_MEASURES];
  if (type === "scatter") return [2, 2];
  return type === "funnel" && dimensions === 0 ? [2, FUNNEL_STEPS] : [1, 1];
}

/** Its parts are amounts that add up, so an average can't be one. */
export const needsAmounts = (type: ChartType, dimensions: number): boolean =>
  type === "stacked_bar" || type === "nps" || (type === "funnel" && dimensions > 0);

const addsUp = (m: Measure) => m.agg === "count" || m.agg === "sum";
// parts of a whole: a response in two of them makes more than there is
const partsOf = (type: ChartType, index: number) =>
  type === "pie" || type === "funnel" || (type === "stacked_bar" && index === 1);

/** Whether the dimension at `index` of this type can be of this field. */
function fitsType(type: ChartType, index: number, f: SourceField): boolean {
  if (type === "line" && index === 0) return f.type === "date"; // time runs along a line
  if (type === "nps") return f.question_type === "nps";
  if (type === "map") return f.type === "unit" || f.type === "branch";
  return !(partsOf(type, index) && f.multiple);
}

const isDate = (source: FormSource, field: string) => source.fields.find((f) => f.field === field)?.type === "date";

/** The fields the dimension at `index` can have, without those the others have. */
export function dimensionChoices(source: FormSource, chart: Pick<Chart, "type" | "query">, index: number): SourceField[] {
  const used = new Set(chart.query.dimensions.filter((_, i) => i !== index).map((d) => d.field));
  return source.fields.filter(
    (f) => f.dimension && !used.has(f.field) && fitsType(chart.type, index, f),
  );
}

/** What each aggregate can be of; for count, also no field at all: the responses. */
export function measureChoices(source: FormSource, agg: Aggregate): SourceField[] {
  return source.fields.filter((f) => (agg === "count" ? !isShared(f.field) : f.measure));
}

export function newDimension(source: FormSource, field: string): Dimension {
  return isDate(source, field) ? { field, bucket: "month" } : { field };
}

/** A measure of the responses, with a name no other has. */
export function newMeasure(measures: Measure[]): Measure {
  let n = 1;
  while (measures.some((m) => m.name === `m${n}`)) n += 1;
  return { name: `m${n}`, agg: "count", field: null };
}

/** Another aggregate, keeping the field when it can still have it. */
export function withAggregate(source: FormSource, measure: Measure, agg: Aggregate): Measure {
  if (agg === "calculated") return { name: measure.name, agg, measure_id: source.measures?.[0]?.id };
  const choices = measureChoices(source, agg);
  const kept = measure.field && choices.some((f) => f.field === measure.field) ? measure.field : null;
  return { name: measure.name, agg, field: kept ?? (agg === "count" ? null : (choices[0]?.field ?? null)) };
}

/** Sorts by nothing the query no longer has. */
export function tidy(chart: Chart): Chart {
  const known = new Set([...chart.query.measures.map((m) => m.name), ...chart.query.dimensions.map((d) => d.field)]);
  const sort = chart.query.sort.filter((s) => known.has(s.by));
  return sort.length === chart.query.sort.length ? chart : { ...chart, query: { ...chart.query, sort } };
}

export const withQuery = (chart: Chart, change: Partial<Chart["query"]>): Chart =>
  tidy({ ...chart, query: { ...chart.query, ...change } });

const isLimit = (limit: number) => Number.isInteger(limit) && limit >= 1 && limit <= LIMIT_MAX;

/** The same chart as another type, with only what that type can show. */
export function withType(chart: Chart, type: ChartType, source: FormSource): Chart {
  const [least, most] = dimensionRange(type);
  const next: Chart = { ...chart, type };
  // a number has no place to correct it, and another type is a fresh start
  const limit = isLimit(chart.query.limit) ? chart.query.limit : DEFAULT_LIMIT;
  const fieldOf = (d: Dimension) => source.fields.find((f) => f.field === d.field);
  let dimensions = chart.query.dimensions.filter((d, i) => {
    const field = fieldOf(d);
    // of a field that is gone, the editor says so; a line finds its date below
    return !field || type === "line" || fitsType(type, type === "stacked_bar" ? i : 0, field);
  });
  if (type === "line") {
    const date = dimensions.find((d) => isDate(source, d.field));
    const first = date?.field ?? (isDate(source, "submitted_at") ? "submitted_at" : source.fields.find((f) => f.type === "date")?.field);
    // without any date it stays as it is, and the editor says what is missing
    if (first) dimensions = [date ?? newDimension(source, first), ...dimensions.filter((d) => d !== date && d.field !== first)];
  }
  dimensions = dimensions.slice(0, most);
  while (dimensions.length < least) {
    const choice = dimensionChoices(source, { type, query: { ...chart.query, dimensions } }, dimensions.length);
    // a question tells more than the day, when the form has one
    const field = choice.find((f) => f.field.startsWith("answers.")) ?? choice[0];
    if (!field) break;
    dimensions = [...dimensions, newDimension(source, field.field)];
  }
  // bars and lines stored with several numbers keep them
  const several = (type === "bar" || type === "line") && dimensions.length < 2;
  const [fewest, highest] = measureRange(type, dimensions.length);
  let measures = several ? chart.query.measures : chart.query.measures.slice(0, highest);
  if (type === "nps") measures = [newMeasure([])];
  else if (needsAmounts(type, dimensions.length)) measures = measures.map((m) => (addsUp(m) ? m : { ...newMeasure([]), name: m.name }));
  while (measures.length < fewest) measures = [...measures, newMeasure(measures)];
  return tidy({ ...next, query: { ...chart.query, limit: type === "nps" ? Math.max(limit, NPS_ROWS) : limit, dimensions, measures } });
}

/** A chart to start from: the form's first question, or its responses by month. */
export function newChart(source: FormSource, type: ChartType = "bar", title = ""): Chart {
  return withType(
    {
      schema: "chart/1.0",
      type,
      title,
      query: {
        schema: "query/1.0",
        source: sourceOf(source),
        measures: [newMeasure([])],
        dimensions: [],
        filters: null,
        sort: [],
        limit: DEFAULT_LIMIT,
      },
    },
    type,
    source,
  );
}

export type ChartProblem =
  | "dimensionMissing" | "tooManyDimensions" | "lineNeedsDate" | "pieMultiple" | "unknownField"
  | "sameDimension" | "measureMissing" | "measureField" | "oneMeasure" | "limit"
  | "npsQuestion" | "npsLimit" | "mapPlace" | "partsMultiple" | "amounts" | "twoMeasures" | "calculatedGone";

/** The first thing the API would refuse, by the rules of T3.8.6 and T3.8.8. */
export function chartProblem(chart: Chart, source: FormSource): ChartProblem | null {
  const { dimensions, measures, limit } = chart.query;
  const fields = new Map(source.fields.map((f) => [f.field, f]));
  const [least, most] = dimensionRange(chart.type);
  if (dimensions.length < least) return "dimensionMissing";
  if (dimensions.length > most) return "tooManyDimensions";
  if (dimensions.some((d) => !fields.get(d.field)?.dimension)) return "unknownField";
  if (new Set(dimensions.map((d) => d.field)).size !== dimensions.length) return "sameDimension";
  if (chart.type === "line" && fields.get(dimensions[0].field)?.type !== "date") return "lineNeedsDate";
  if (chart.type === "pie" && fields.get(dimensions[0].field)?.multiple) return "pieMultiple";
  if (chart.type === "nps" && fields.get(dimensions[0].field)?.question_type !== "nps") return "npsQuestion";
  if (chart.type === "map" && !["unit", "branch"].includes(fields.get(dimensions[0].field)?.type ?? "")) return "mapPlace";
  if (dimensions.some((d, i) => partsOf(chart.type, i) && fields.get(d.field)?.multiple)) return "partsMultiple";
  if (measures.length === 0) return "measureMissing";
  if (measures.some((m) => m.agg === "calculated" && !source.measures?.some((c) => c.id === m.measure_id))) return "calculatedGone";
  if (measures.some((m) => m.agg !== "count" && m.agg !== "calculated" && !m.field)) return "measureField";
  if (measures.length < measureRange(chart.type, dimensions.length)[0]) return "twoMeasures";
  if (chart.type === "nps" && (measures[0].agg !== "count" || measures[0].field)) return "amounts";
  if (needsAmounts(chart.type, dimensions.length) && !measures.every(addsUp)) return "amounts";
  // any field can be counted, though the editor offers only questions for it
  if (measures.some((m) => m.field && !(m.agg === "count" ? fields.has(m.field) : fields.get(m.field)?.measure))) return "unknownField";
  const several = chart.type === "bar" || chart.type === "line" ? dimensions.length < 2 : measureRange(chart.type, dimensions.length)[1] > 1;
  if (measures.length > 1 && !several) return "oneMeasure";
  if (!isLimit(limit)) return "limit";
  if (chart.type === "nps" && limit < NPS_ROWS) return "npsLimit";
  return null;
}

/** How big a new widget is. */
export function sizeFor(type: ChartType): { w: number; h: number } {
  if (type === "kpi") return { w: 3, h: 2 };
  return type === "nps" ? { w: 4, h: 4 } : { w: 6, h: 4 };
}

/** An id for a part of a dashboard: the API takes letters, digits, - and _, up to 40. */
export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}
