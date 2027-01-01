import type { Rule } from "@/utils/rules/engine";

// Dashboards on form data (E3.8). The stored documents, query/1.0, chart/1.0
// and dashboard/1.0, are described in cx-api/modules/schemas/dto.py.

// ── stored documents ────────────────────────────────────────────────────────

export type ChartType = "bar" | "line" | "pie" | "table" | "kpi";
export type Aggregate = "count" | "sum" | "avg" | "min" | "max";
export type Bucket = "day" | "week" | "month" | "quarter" | "year";

export interface Measure {
  // the key of its column in an answer
  name: string;
  agg: Aggregate;
  // none: count counts the responses
  field?: string | null;
  label?: string;
}

export interface Dimension {
  // "submitted_at", "unit", ... or "answers.<question key>"
  field: string;
  bucket?: Bucket | null;
  label?: string;
}

export interface Sort {
  // a measure's name or a dimension's field
  by: string;
  direction: "asc" | "desc";
}

/** What a chart is made of (E4.6): see utils/visualisation/source.ts. */
export type Source =
  | { type: "form"; form_id: number }
  | { type: "workflow"; workflow_id: number }
  | { type: "workflow_tasks"; workflow_id: number }
  | { type: "table"; table_id: number }
  | { type: "dataset"; dataset_id: number };

export interface Query {
  schema: "query/1.0";
  source: Source;
  measures: Measure[];
  dimensions: Dimension[];
  filters?: Rule | null;
  sort: Sort[];
  limit: number;
}

export interface Chart {
  schema: "chart/1.0";
  type: ChartType;
  title: string;
  query: Query;
}

/** Where a widget sits on the 12 columns of the page. */
export interface Place {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Widget extends Place {
  chart: Chart;
}

/** A chart on a form this person may not see: only that it is there. */
export interface LockedWidget extends Place {
  locked: true;
}

export type AnyWidget = Widget | LockedWidget;

export interface GlobalFilter {
  id: string;
  dimension: string;
  label?: string;
}

export interface DashboardDefinition<W = AnyWidget> {
  schema: "dashboard/1.0";
  widgets: W[];
  filters: GlobalFilter[];
}

// ── the API ─────────────────────────────────────────────────────────────────

export interface DashboardSummary {
  id: number;
  name: string;
  description: string | null;
  widget_count: number;
  created_by_me: boolean;
  updated_at: string;
  can_edit: boolean;
  can_delete: boolean;
}

export interface DashboardRead {
  id: number;
  name: string;
  description: string | null;
  definition: DashboardDefinition;
  etag: string;
  can_edit: boolean;
  can_delete: boolean;
  updated_at: string;
}

export interface DashboardWrite {
  name: string;
  description?: string | null;
  definition?: DashboardDefinition;
}

export interface SourceForm {
  form_id: number;
  name: string;
}

export type FieldType = "date" | "unit" | "branch" | "employee" | "status" | "choice" | "boolean" | "number" | "text";

// a value of a cell, an option or a filter
export type Value = string | number | boolean | null;

export interface FieldOption {
  value: Value;
  label: string;
}

export interface SourceField {
  field: string;
  // a question's own text; a shared field's is said in the page's language
  label: string;
  type: FieldType;
  dimension: boolean;
  measure: boolean;
  // a response can count under several of its values
  multiple: boolean;
  options: FieldOption[] | null;
  question_type: string | null;
}

export interface OtherSource {
  source: Source;
  name: string;
}

/** A source and what can be charted of it. */
export interface FormSource {
  // a form; any other source has `source`
  form_id?: number;
  source?: Source;
  name: string;
  fields: SourceField[];
}

/** A dashboard filter as it is sent with a query. */
export type FilterRequest =
  | { dimension: string; values: Value[] }
  // both days included, in the organisation's time zone
  | { dimension: string; from?: string; to?: string };

export interface ResultColumn {
  key: string;
  kind: "dimension" | "measure";
  type: FieldType;
  bucket: Bucket | null;
  label: string;
  options: FieldOption[] | null;
}

export type ResultRow = Record<string, Value>;

export interface QueryResult {
  columns: ResultColumn[];
  rows: ResultRow[];
  // the names of the unit, branch and employee ids: column -> id -> name
  labels: Record<string, Record<string, string>>;
  // there were more rows than the query's limit
  truncated: boolean;
  scope: "organisation" | "units";
  timezone: string;
  applied_filters: string[];
}

export interface ReadyMade {
  form_id: number;
  name: string;
  definition: DashboardDefinition<Widget>;
}

export interface SavedQuery {
  id: number;
  name: string;
  // null: of another source, which the definition names
  form_id: number | null;
  definition: Chart;
  created_by_me: boolean;
  can_delete: boolean;
}

/** A chart that asks for something its source no longer has. */
export interface BrokenWidget {
  dashboard_id: number;
  dashboard: string;
  widget_id: string;
  title: string;
  source_name: string;
  missing: { field: string; label: string }[];
}

export function isLocked(widget: AnyWidget): widget is LockedWidget {
  return "locked" in widget && widget.locked === true;
}
