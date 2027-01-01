import type { FilterOption } from "@/dto/results/results";
import type { AnyWidget, FilterRequest, FormSource, Query, QueryResult, Source, SourceField, Value } from "@/dto/visualisation/dashboard";
import { isLocked } from "@/dto/visualisation/dashboard";
import { dayOf, optionOf } from "./format";
import { isShared, keyOf } from "./source";

// The values of a dashboard's filters (T3.8.10). They live in the page's
// address, never in the dashboard: "?unit=3&unit=5&submitted_at=2026-01-01..".

export const MAX_FILTERS = 10;
export const MAX_VALUES = 200;

/** A date filter has a range, any other the values picked, as texts. */
export interface FilterValue {
  from: string;
  to: string;
  values: string[];
}
export type FilterState = Record<string, FilterValue>;

export const NO_VALUE: FilterValue = { from: "", to: "", values: [] };
export const DATE_FILTER = "submitted_at";

const ID = /^[1-9]\d{0,9}$/;
const MAX_ID = 2_147_483_647;
const IDS = ["unit", "branch", "employee"];
const STATUSES = ["submitted", "late"];

export const isActive = (value: FilterValue | undefined): boolean =>
  value !== undefined && (value.from !== "" || value.to !== "" || value.values.length > 0);

function valid(dimension: string, text: string): boolean {
  if (IDS.includes(dimension)) return ID.test(text) && Number(text) <= MAX_ID;
  if (dimension === "status") return STATUSES.includes(text);
  return text !== "";
}

// the days the API takes. A year being typed goes through 0002, 0020 and 0202
const inReach = (text: string) => dayOf(text) !== null && text >= "1900-01-01" && text <= "2999-12-31";
const day = (text: string) => (inReach(text) ? text : "");

/** The filters an address holds, of the dimensions the dashboard filters by. */
export function readFilters(params: { getAll(name: string): string[] }, dimensions: string[]): FilterState {
  const state: FilterState = {};
  for (const dimension of dimensions) {
    const texts = params.getAll(dimension);
    let value: FilterValue;
    if (dimension === DATE_FILTER) {
      const [from = "", to = ""] = (texts[0] ?? "").split("..");
      value = { from: day(from), to: day(to), values: [] };
    } else {
      const values = [...new Set(texts)].filter((t) => valid(dimension, t)).slice(0, MAX_VALUES);
      value = { from: "", to: "", values };
    }
    if (isActive(value)) state[dimension] = value;
  }
  return state;
}

/** The address's query with these filters, or "". What else it holds stays. */
export function writeFilters(current: string, dimensions: string[], state: FilterState): string {
  const params = new URLSearchParams(current);
  for (const dimension of dimensions) {
    params.delete(dimension);
    const value = state[dimension];
    if (!isActive(value)) continue;
    if (dimension === DATE_FILTER) params.set(dimension, `${value.from}..${value.to}`);
    else for (const v of value.values) params.append(dimension, v);
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** Why the dates can't be asked for: a year out of reach, or an end before the start. */
export function rangeProblem(state: FilterState): "reach" | "order" | null {
  const { from, to } = state[DATE_FILTER] ?? NO_VALUE;
  if ([from, to].some((d) => d !== "" && !inReach(d))) return "reach";
  return from !== "" && to !== "" && from > to ? "order" : null;
}

/** A picked text as the value the field really has. */
function typed(dimension: string, text: string, field: SourceField | undefined): Value {
  if (IDS.includes(dimension)) return Number(text);
  const option = optionOf(field?.options ?? null, text);
  if (option) return option.value;
  if (field?.type === "boolean") return text === "true";
  if (field?.type === "number" && text.trim() !== "" && Number.isFinite(Number(text))) return Number(text);
  return text;
}

/** The filters that have a value. */
export const activeOf = (state: FilterState, dimensions: string[]): string[] => [...new Set(dimensions)].filter((d) => isActive(state[d]));

/** A filter on a question or column: only the source's fields tell what its values are. */
export const needsFields = (dimension: string): boolean => !isShared(dimension);

/**
 * As POST /dashboards/query takes them, for a chart on a form with these
 * fields. One on a question the form doesn't have is left out: it wouldn't
 * apply, and the type of its values would be a guess.
 */
export function toRequest(state: FilterState, dimensions: string[], fields: SourceField[]): FilterRequest[] {
  const out: FilterRequest[] = [];
  for (const dimension of activeOf(state, dimensions).slice(0, MAX_FILTERS)) {
    const value = state[dimension];
    const field = fields.find((f) => f.field === dimension);
    if (needsFields(dimension) && !field) continue;
    if (dimension === DATE_FILTER) {
      out.push({ dimension, ...(value.from && { from: value.from }), ...(value.to && { to: value.to }) });
    } else {
      out.push({ dimension, values: value.values.map((v) => typed(dimension, v, field)) });
    }
  }
  return out;
}

/** The active filters that this answer doesn't follow. */
export const notApplied = (active: string[], applied: string[]): string[] => active.filter((d) => !applied.includes(d));

/** The keys of the sources the dashboard's charts read, each once. */
export function sourcesOf(widgets: AnyWidget[]): string[] {
  return [...new Set(widgets.flatMap((w) => (isLocked(w) ? [] : [keyOf(w.chart.query.source)])))];
}

/** Whether a dashboard can be filtered by a field: its values can be picked. */
export function canFilterBy(field: SourceField): boolean {
  if (!field.dimension) return false;
  if (field.type === "date") return field.field === DATE_FILTER;
  if (field.type === "text" || field.field === "assignee") return false;
  if (field.type === "choice" || field.type === "number") return (field.options?.length ?? 0) > 0;
  return true;
}

/**
 * The fields of several forms by name. A question two forms share (a copied
 * form keeps its keys) has the options of both.
 */
export function mergeFields(sources: FormSource[]): Record<string, SourceField> {
  const out: Record<string, SourceField> = {};
  for (const field of sources.flatMap((s) => s.fields)) {
    const before = Object.hasOwn(out, field.field) ? out[field.field] : undefined;
    if (!before) out[field.field] = field;
    else if (before.options && field.options) {
      const more = field.options.filter((o) => !optionOf(before.options, o.value));
      if (more.length > 0) out[field.field] = { ...before, options: [...before.options, ...more] };
    }
  }
  return out;
}

export type PlaceDimension = "unit" | "branch" | "employee";

/** Asks which units, branches or employees a form's responses, or another source's rows, are counted under. */
export function placesQuery(of: number | Source, field: string): Query {
  return {
    schema: "query/1.0",
    source: typeof of === "number" ? { type: "form", form_id: of } : of,
    measures: [{ name: "n", agg: "count" }],
    dimensions: [{ field }],
    filters: null,
    sort: [],
    limit: 10_000,
  };
}

/** The answer's ids with their names; one whose name didn't come can't be offered. */
export function placesOf(result: QueryResult, dimension: string): FilterOption[] {
  const names = result.labels[dimension] ?? {};
  return result.rows.flatMap((row) => {
    const id = row[dimension];
    return typeof id === "number" && names[String(id)] ? [{ id, name: names[String(id)] }] : [];
  });
}

/** Those of several forms, each once, by name. */
export function mergeChoices(lists: FilterOption[][]): FilterOption[] {
  return [...new Map(lists.flat().map((o) => [o.id, o])).values()].sort((a, b) => a.name.localeCompare(b.name));
}
