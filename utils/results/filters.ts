import type { ResultsFilters } from "@/dto/results/results";
import type { SubmissionStatus } from "@/dto/submission/submission";

// What the filter bar holds (T2.7.4), as its inputs hold it. The same bar is
// on a form's results and submissions pages, and links between them carry it.
export interface FilterState {
  unit: string;
  branch: string;
  employee: string;
  status: string;
  // dates as the inputs give them: YYYY-MM-DD, both inclusive
  from: string;
  to: string;
  minScore: string;
  maxScore: string;
}

export const NO_FILTERS: FilterState = {
  unit: "", branch: "", employee: "", status: "", from: "", to: "", minScore: "", maxScore: "",
};

const KEYS = Object.keys(NO_FILTERS) as (keyof FilterState)[];
const STATUSES: readonly string[] = ["in_progress", "submitted", "late", "expired"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const idOf = (text: string) => (/^\d{1,9}$/.test(text) ? Number(text) : undefined);

function scoreOf(text: string): number | undefined {
  const n = Number(text);
  return text.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined;
}

/** Midnight where the reader is, `days` after the date. */
function localMidnight(date: string, days = 0): string | undefined {
  if (!DATE.test(date)) return undefined;
  const [y, m, d] = date.split("-").map(Number);
  const at = new Date(y, m - 1, d + days);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

export function activeCount(state: FilterState): number {
  return KEYS.filter((k) => state[k] !== "").length;
}

/** The first range that ends before it starts, or null. */
export function rangeProblem(state: FilterState): "dates" | "scores" | null {
  if (DATE.test(state.from) && DATE.test(state.to) && state.from > state.to) return "dates";
  const [low, high] = [scoreOf(state.minScore), scoreOf(state.maxScore)];
  if (low !== undefined && high !== undefined && low > high) return "scores";
  return null;
}

/** For the results endpoints. */
export function toResultsFilters(state: FilterState): ResultsFilters {
  const filters: ResultsFilters = {};
  const [unit, branch, employee] = [idOf(state.unit), idOf(state.branch), idOf(state.employee)];
  if (unit !== undefined) {
    filters.unit_ids = [unit];
    filters.include_sub_units = true;
  }
  if (branch !== undefined) filters.branch_ids = [branch];
  if (employee !== undefined) filters.subject_employee_ids = [employee];
  if (STATUSES.includes(state.status)) filters.statuses = [state.status as SubmissionStatus];
  filters.min_score = scoreOf(state.minScore);
  filters.max_score = scoreOf(state.maxScore);
  filters.submitted_from = localMidnight(state.from);
  filters.submitted_to = localMidnight(state.to, 1);
  return filters;
}

/** For GET /submissions. */
export function toListParams(state: FilterState) {
  return {
    unit_id: idOf(state.unit),
    branch_id: idOf(state.branch),
    subject_employee_id: idOf(state.employee),
    status_in: STATUSES.includes(state.status) ? state.status : undefined,
    submitted_from: localMidnight(state.from),
    submitted_to: localMidnight(state.to, 1),
    min_score: scoreOf(state.minScore),
    max_score: scoreOf(state.maxScore),
  };
}

/** "?unit=3&from=2026-11-01", or "" without filters. */
export function toQueryString(state: FilterState): string {
  const params = new URLSearchParams();
  for (const k of KEYS) if (state[k]) params.set(k, state[k]);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function fromQuery(params: { get(name: string): string | null }): FilterState {
  return Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? ""])) as unknown as FilterState;
}
