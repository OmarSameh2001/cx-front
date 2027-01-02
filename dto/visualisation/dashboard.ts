import type { Rule } from "@/utils/rules/engine";

// Dashboards on form data (E3.8). The stored documents, query/1.0, chart/1.0
// and dashboard/1.0, are described in cx-api/modules/schemas/dto.py.

// ── stored documents ────────────────────────────────────────────────────────

export type ChartType =
  | "bar" | "line" | "pie" | "table" | "kpi" | "stacked_bar" | "nps" | "heatmap" | "funnel" | "scatter" | "map";
// "calculated": by the calculated measure that measure_id names (E4.7)
export type Aggregate = "count" | "sum" | "avg" | "min" | "max" | "calculated";
export type Bucket = "day" | "week" | "month" | "quarter" | "year";

export interface Measure {
  // the key of its column in an answer
  name: string;
  agg: Aggregate;
  // none: count counts the responses
  field?: string | null;
  label?: string;
  measure_id?: number;
}

/** A number a formula works with: an aggregate, of some of the rows. */
export interface MeasureInput {
  name: string;
  agg: Exclude<Aggregate, "calculated">;
  field?: string | null;
  filters?: Rule | null;
}

/** The stored document of a calculated measure, measure/1.0. */
export interface MeasureDefinition {
  schema: "measure/1.0";
  source: Source;
  inputs: MeasureInput[];
  formula: Rule;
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
  shared_with_me: boolean;
  visibility: Visibility;
  updated_at: string;
  can_edit: boolean;
  can_delete: boolean;
  can_share: boolean;
}

// who may open it beside its maker, admins and those it is shared with:
// nobody, or whoever sees one of its sources
export type Visibility = "private" | "data";
export type ShareKind = "role" | "employee" | "unit";

export interface Share {
  kind: ShareKind;
  id: number;
  // null: somebody this person may not read
  name: string | null;
  can_edit: boolean;
}

export interface Sharing {
  visibility: Visibility;
  shares: Share[];
  // what this person may add
  kinds: ShareKind[];
  etag: string;
}

export interface DashboardRead {
  id: number;
  name: string;
  description: string | null;
  definition: DashboardDefinition;
  etag: string;
  can_edit: boolean;
  can_delete: boolean;
  can_share: boolean;
  // as a PNG or PDF: only where a worker draws them
  can_export: boolean;
  visibility: Visibility;
  updated_at: string;
}

export interface DashboardLink {
  id: number;
  // the end of its address
  token: string;
  expires_at: string;
  created_at: string;
  created_by_me: boolean;
  // false: who made it may not share the dashboard any more, so it opens nothing
  works: boolean;
}

export type FileFormat = "png" | "pdf";

export interface DashboardFile {
  id: number;
  format: FileFormat;
  status: "pending" | "running" | "done" | "failed";
}

export interface ScheduleWrite {
  frequency: "daily" | "weekly" | "monthly";
  // of the week, 0 is Monday; of the month, 1 to 28; null for every day
  day: number | null;
  hour: number;
  // which days' responses: all, or the day, week or month before
  period: "all" | "day" | "week" | "month";
  recipient_ids: number[];
  is_active: boolean;
}

export interface Recipient {
  id: number;
  // null: somebody this person may not read
  name: string | null;
}

export interface Schedule extends Omit<ScheduleWrite, "recipient_ids"> {
  id: number;
  recipients: Recipient[];
  next_run_at: string | null;
  last_run_at: string | null;
  timezone: string;
  // somebody it is for can't open the dashboard; not who
  some_skipped: boolean;
}

/** A dashboard as this person saw it at a moment (T4.9.4). */
export interface Snapshot {
  id: number;
  dashboard_id: number;
  name: string;
  taken_at: string;
  period_from: string | null;
  period_to: string | null;
  definition: DashboardDefinition;
  // by widget; null: it couldn't be worked out
  results: Record<string, QueryResult | null>;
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
  measures?: CalculatedMeasure[];
}

export interface CalculatedMeasure {
  id: number;
  name: string;
  definition: MeasureDefinition;
  can_edit: boolean;
  etag: string;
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
  // where the units and branches are, by id, when a map asked
  places?: Record<string, { latitude: number; longitude: number }>;
  // there were more rows than the query's limit
  truncated: boolean;
  scope: "organisation" | "units";
  timezone: string;
  applied_filters: string[];
}

/** One mark of a chart: its values of the chart's dimensions. */
export type Mark = { field: string; value: Value }[];

/** A response or a run behind a chart (T4.7.4). */
export interface ChartRecord {
  id: number;
  name: string;
  status: string;
  at: string | null;
  outcome: string | null;
  sender: string | null;
  anonymous: boolean;
  score: number | null;
}

export interface ChartRecords {
  kind: "submission" | "workflow_instance";
  items: ChartRecord[];
  total: number;
  truncated: boolean;
}

export interface ReadyMade {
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
