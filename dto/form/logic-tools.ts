// The builder's logic tools (T2.11.12): warnings about dead ends, and a
// path tester that runs the API's dry run (T2.10.26) on the saved draft.

export type LogicWarningCode =
  | "unreached_section"
  | "route_never_holds"
  | "route_shadowed"
  | "question_never_shown"
  | "rule_reads_missing"
  | "section_empty";

export interface LogicWarning {
  code: LogicWarningCode;
  section_id?: number | null;
  field_id?: number | null;
  // the question a rule reads that isn't there
  key?: string | null;
}

export interface LogicCheckRead {
  warnings: LogicWarning[];
}

export interface DryRunPayload {
  // by question id
  answers: Record<string, unknown>;
  version: "draft" | "published";
  // the unit and role to try as (T2.11.13): the builder's test values only
  respondent?: { unit?: number | null; role?: number | null };
}

export interface DryRunQuestion {
  field_id: number;
  key?: string | null;
  question: string;
  type: string;
  section_id?: number | null;
}

export interface DryRunProblem {
  field_id?: number | null;
  key?: string | null;
  code: string;
  detail: string;
}

export interface DryRunRead {
  version?: number | null;
  sections?: number[] | null;
  shown: DryRunQuestion[];
  skipped: string[];
  answers: Record<string, unknown>;
  unknown: string[];
  problems: DryRunProblem[];
  score?: { total: number; scored?: boolean; passed?: boolean | null; band?: string | null } | null;
  ending?: { id: number; title: string; message?: string | null } | null;
}
