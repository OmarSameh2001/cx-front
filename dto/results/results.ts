import type { SubmissionStatus } from "@/dto/submission/submission";

// Results of a form's finished responses (E2.7). Always the caller's
// organisation, and their units unless they may see all of it.

export interface ResultsFilters {
  unit_ids?: number[];
  // with the units under them
  include_sub_units?: boolean;
  branch_ids?: number[];
  subject_employee_ids?: number[];
  statuses?: SubmissionStatus[];
  min_score?: number;
  max_score?: number;
  // submitted_from <= time < submitted_to
  submitted_from?: string;
  submitted_to?: string;
}

// what a question's answers are shown as (T4.8.2)
export type ChartKind = "average" | "bar" | "pie" | "table" | "nps" | "answers";

export interface ChartChoices {
  form_id: number;
  // `kinds`: what it can be shown as; `usual`: what it is unless somebody chose
  questions: { key: string; section_id: number | null; kinds: ChartKind[]; usual: ChartKind[]; charts: ChartKind[] }[];
  sections: { id: number; title: string; hidden: boolean }[];
  can_edit: boolean;
  etag: string;
}

export interface NpsMetric {
  questions: number;
  answers: number;
  promoters: number;
  passives: number;
  detractors: number;
  score: number | null;
}

export interface CsatMetric {
  questions: number;
  answers: number;
  satisfied: number;
  // % satisfied
  score: number | null;
}

export interface CesMetric {
  questions: number;
  answers: number;
  easy: number;
  // the average on 1-7, and the % who found it easy
  score: number | null;
  easy_percent: number | null;
}

export interface ResultsOverview {
  form_id: number;
  scope: "organisation" | "units";
  started: number;
  responses: number;
  by_status: Record<SubmissionStatus, number>;
  completion_rate: number | null;
  scored_responses: number;
  average_score: number | null;
  // the same in points: earned, and possible on average (T2.11.4)
  average_points?: number | null;
  average_max_points?: number | null;
  timed_responses: number;
  average_seconds: number | null;
  median_seconds: number | null;
  // a metric is null when no question has its tag
  metrics: { nps: NpsMetric | null; csat: CsatMetric | null; ces: CesMetric | null };
}

export interface QuestionSummary {
  key: string;
  field_id: number;
  type: string;
  question: string;
  answered: number;
  avg: number | null;
  min: number | null;
  max: number | null;
  distribution: { value: string; count: number }[] | null;
  nps: { promoters: number; passives: number; detractors: number; score: number | null } | null;
  grid: { row: string; counts: Record<string, number> }[] | null;
  tags: string[];
  // the latest answers of a text question
  samples: string[] | null;
  // a ranking's options as respondents placed them (T2.10.9)
  ranking?: { option: string; ranked: number; average: number | null; first: number }[] | null;
  // a picker's answers by code: what each shows (T2.10.10)
  labels?: Record<string, string> | null;
}

export interface ResultsSummary {
  form_id: number;
  scope: "organisation" | "units";
  questions: QuestionSummary[];
}

export interface FilterOption {
  id: number;
  name: string;
}

// What a form's responses are about, so what they can be filtered by
export interface FilterOptions {
  units: FilterOption[];
  branches: FilterOption[];
  employees: FilterOption[];
}

export type ExportFormat = "csv" | "xlsx";
