import type { FieldType } from "./form-field";
import type { FormTheme, MediaLinks, QuestionConfig } from "./question-config";
import type { Rule } from "@/utils/rules/engine";

export type SubmitterType = "employee" | "customer";
export type FormType = "questionnaire" | "exam";
// Where a branching answer or a section default leads: a section id, or
// "end" to finish the form.
export type SectionTarget = number | "end";

export type MyStatus =
  | "not_started"
  | "in_progress"
  | "submitted"
  | "late"
  | "expired";

// After a section: when `when` (a rule, see utils/form/logic.ts) holds, go
// to `to`. A section's routes are tried in order (E2.3).
export interface SectionRoute {
  when: Rule;
  to: SectionTarget;
}

export interface FormSection {
  id: number;
  title: string;
  description?: string | null;
  order: number;
  score_weight: number;
  // where to go after this section when no route applies;
  // null/missing means the next section by order
  next_section_id?: SectionTarget | null;
  routes?: SectionRoute[] | null;
}

export interface FormFieldCreatePayload {
  // on update: existing field id to edit in place; omit for a new field
  id?: number;
  question: string;
  type: FieldType;
  options?: string[] | null;
  right_answer?: string | null;
  order: number;
  help_text?: string | null;
  is_required: boolean;
  score_weight: number;
  section_id?: number | null;
  // legacy answer -> section jumps; the server saves them as section routes
  branching?: Record<string, SectionTarget> | null;
  // what rules call the question: a new one may bring its own (E2.3)
  key?: string | null;
  // the rule that shows the question; null: always
  visible_if?: Rule | null;
  // per-type settings; an existing question sent without it keeps its own
  config?: QuestionConfig | null;
  // points per answer for scale, rating, NPS and Likert (E2.4); an existing
  // question sent without it keeps its own
  scoring?: QuestionScoring | null;
  // labels for reading results (T2.7.3); an existing question sent without them keeps its own
  tags?: string[] | null;
}

// A scale, rating, NPS or Likert question's points (E2.4, T2.4.2). An answer
// earns the question's weight times its points over the most points.
export interface QuestionScoring {
  // points per answer from the low end up; missing: each answer's own value
  points?: number[] | null;
  // the low end earns the most (a negatively worded question)
  reverse?: boolean;
  // Likert statements scored the other way round, by row label
  reverse_rows?: string[];
  // short answers: right when the answer is one of these, as written (T2.10.5)
  accepted?: string[];
  // choice questions: an explanation per option, shown after submitting (T2.11.17)
  feedback?: Record<string, string>;
}

// How a question that earned nothing counts: as 0 out of its weight, or not at all
export type GapRule = "zero" | "exclude";

export interface GradeBand {
  label: string;
  // from this score (0-100) up to the next band
  min_score: number;
}

// How a form is scored (E2.4), frozen into each published version. The API
// serves it with its defaults.
export interface FormScoring {
  // the "scored" switch: a questionnaire is scored only when it's on; exams always are
  enabled: boolean;
  pass_mark?: number | null;
  section_pass_marks?: { section_id: number; min_score: number }[];
  bands?: GradeBand[];
  // shown but left blank
  unanswered?: GapRule;
  // hidden by a rule, or on a section the path skipped
  hidden?: GapRule;
  // a scale answered "not applicable"
  not_applicable?: GapRule;
  // round scores to this many decimals; null: not rounded
  decimals?: number | null;
}

export const DEFAULT_SCORING: FormScoring = {
  enabled: false,
  pass_mark: null,
  section_pass_marks: [],
  bands: [],
  unanswered: "zero",
  hidden: "exclude",
  not_applicable: "exclude",
  decimals: null,
};

// POST /forms/{id}/regrade (T2.4.7): the published answer key went to the
// older versions listed, and every response is being regraded.
export interface FormRegradeRead {
  version: number;
  versions_fixed: number[];
  questions: string[];
}

export interface FormFieldRead extends FormFieldCreatePayload {
  id: number;
  key: string;
}

// What respondents see after submitting (T2.2.2): the first ending whose
// conditions all hold; one without conditions catches the rest.
export interface EndingScreen {
  id: number;
  title: string;
  message?: string | null;
  redirect_url?: string | null;
  // sent on to another published form of the organisation (T2.11.6)
  next_form_id?: number | null;
  // conditions: a score range (0-100) and the section the path ended on
  min_score?: number | null;
  max_score?: number | null;
  section_id?: number | null;
}

export type NotifyChannel = "in_app" | "email" | "sms" | "whatsapp" | "slack";

// A value a prefilled link carries and the response keeps (T2.2.7)
export interface HiddenFieldDef {
  key: string;
  label?: string | null;
}

// How a form takes responses (E2.2). Missing keys read as their defaults.
export interface FormBehaviour {
  opens_at?: string | null;
  closes_at?: string | null;
  closed_message?: string | null;
  endings?: EndingScreen[];
  notify?: { employee_ids: number[]; channels: NotifyChannel[] } | null;
  one_response_per_person?: boolean;
  allow_resume?: boolean;
  // on by default: asked for when the server has a CAPTCHA set up
  captcha?: boolean;
  hidden_fields?: HiddenFieldDef[];
  // who and which branch a response is about (T2.5.1); null: not asked
  subject?: { employee: "off" | "optional" | "required"; unit: "off" | "optional" | "required" } | null;
  anonymous?: boolean;
  shuffle_questions?: boolean;
  shuffle_options?: boolean;
  show_progress?: boolean;
  // question numbers are shown unless this is on (T2.11.2)
  hide_question_numbers?: boolean;
  // one question per screen (T2.10.12)
  layout?: "classic" | "one_per_screen";
  // the public page's language and direction (T2.8.1); auto: the respondent's own
  language?: "auto" | import("@/i18n/locales").Locale;
  edit_window_minutes?: number | null;
  // closes the form after this many responses (T2.11.8); null: no limit
  response_limit?: number | null;
  // a notice to tick before answering (T2.11.10)
  consent?: { text: string; required: boolean } | null;
  // respondents who gave an email address get a copy of their answers (T2.11.11)
  email_receipt?: boolean;
  // exams: which of a person's attempts count in results (T2.11.15)
  attempt_policy?: "all" | "best" | "latest" | "average";
}

// The settings the builder sends this way; time limit, attempts and
// revealed results still go top-level.
export interface FormSettingsPayload extends FormBehaviour {
  theme?: FormTheme | null;
}

export interface PrefillLinkPayload {
  hidden?: Record<string, string>;
  answers?: Record<string, unknown>;
  expires_in_days?: number | null;
  // who and which branch the responses are about, e.g. a QR code at a branch (T2.5.1)
  subject_employee_id?: number | null;
  subject_unit_id?: number | null;
}

export interface PrefillLinkRead {
  // add as ?prefill=<token> to the form's link
  token: string;
  expires_at: string | null;
}

export interface FormCreatePayload {
  name: string;
  source_type?: string | null;
  type?: FormType;
  description?: string | null;
  submitter_type: SubmitterType[];
  assigned_to_units?: number[] | null;
  time_limit_minutes?: number | null;
  max_attempts?: number | null;
  results_revealed?: boolean;
  settings?: FormSettingsPayload;
  // how the form is scored (E2.4); missing: the defaults on create, unchanged on update
  scoring?: FormScoring | null;
  fields: FormFieldCreatePayload[];
  sections?: FormSection[] | null;
}

// A published version, as the list shows it (T1.5.4)
export interface FormVersionSummary {
  id: number;
  number: number;
  published_at: string;
  published_by: number | null;
  question_count: number;
  submission_count: number;
}

export interface DiffItem {
  // a question's key or a section's id
  ref: string | number;
  label: string;
  // the attributes that differ
  changes: string[];
}

export interface DiffPart {
  added: DiffItem[];
  removed: DiffItem[];
  changed: DiffItem[];
}

export interface FormVersionDiff {
  from_number: number | null;
  to: number | "draft";
  questions: DiffPart;
  sections: DiffPart;
  scoring_changed: boolean;
}

export interface FormSummary {
  id: number;
  name: string;
  type: FormType;
  is_active: boolean;
  is_archived: boolean;
  submitter_type: string[];
  assigned_to_units: number[] | null;
  time_limit_minutes: number | null;
  max_attempts: number | null;
  results_revealed: boolean;
  created_at: string;
  created_by: number | null;
  current_version_id?: number | null;
  // a public link exists
  has_public_link?: boolean;
}

export interface AssignedFormSummary extends FormSummary {
  my_status: MyStatus;
  attempts_used: number;
  // whether it takes responses now, by its dates
  availability?: "open" | "not_yet_open" | "closed";
  opens_at?: string | null;
  closes_at?: string | null;
  // the caller may start (or carry on with) an attempt now
  can_start?: boolean;
}

export interface FormRead {
  id: number;
  name: string;
  source_type: string | null;
  type: FormType;
  description: string | null;
  submitter_type: SubmitterType[];
  assigned_to_units: number[] | null;
  time_limit_minutes: number | null;
  max_attempts: number | null;
  results_revealed: boolean;
  public_token: string | null;
  is_active: boolean;
  is_archived: boolean;
  created_at: string;
  created_by: number | null;
  fields: FormFieldRead[];
  sections?: FormSection[] | null;
  // a response has been submitted (drafts don't count); it keeps the version it answered
  has_submissions?: boolean;
  settings?: FormSettingsPayload;
  // the draft's scoring config, with its defaults (E2.4)
  scoring?: FormScoring;
  // the version respondents get; null before the first publish
  current_version?: { id: number; number: number; published_at: string } | null;
  // the draft differs from the version respondents get
  has_unpublished_changes?: boolean;
  // a fingerprint of the draft, sent back as If-Match when saving (T2.10.11)
  draft_etag?: string | null;
  // links to the pictures the draft and the theme use, by file id
  media?: MediaLinks;
}
