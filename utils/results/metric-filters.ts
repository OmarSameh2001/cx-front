import type { FilterRequest, Query } from "@/dto/visualisation/dashboard";
import { toResultsFilters, type FilterState } from "./filters";

/**
 * The filters of a form's results as a chart's query takes them. A metric
 * counts finished responses only, so a status of one that isn't finished is
 * `left` out, and the page says so.
 */
export function toMetricFilters(state: FilterState): { filters: FilterRequest[]; rule: Query["filters"]; left: boolean } {
  const same = toResultsFilters(state);
  const filters: FilterRequest[] = [];
  if (same.unit_ids) filters.push({ dimension: "unit", values: same.unit_ids });
  if (same.branch_ids) filters.push({ dimension: "branch", values: same.branch_ids });
  if (same.subject_employee_ids) filters.push({ dimension: "employee", values: same.subject_employee_ids });
  const finished = same.statuses?.filter((s) => s === "submitted" || s === "late") ?? [];
  if (finished.length > 0) filters.push({ dimension: "status", values: finished });
  const [from, to] = [same.submitted_from && state.from, same.submitted_to && state.to];
  if (from || to) filters.push({ dimension: "submitted_at", ...(from && { from }), ...(to && { to }) });
  const score = { var: "score" };
  const bounds = [
    ...(same.min_score !== undefined ? [{ ">=": [score, same.min_score] }] : []),
    ...(same.max_score !== undefined ? [{ "<=": [score, same.max_score] }] : []),
  ];
  return { filters, rule: bounds.length > 0 ? ({ and: bounds } as unknown as Query["filters"]) : null, left: !!same.statuses && finished.length === 0 };
}
