import type { FormType, SectionRoute, SectionTarget } from "@/dto/form/form";
import type { FieldType } from "@/dto/form/form-field";
import type { FormTheme, MediaLinks, QuestionConfig } from "@/dto/form/question-config";
import type { Rule } from "@/utils/rules/engine";

export type SubmissionStatus =
  | "in_progress"
  | "submitted"
  | "late"
  | "expired";

export interface SubmissionStartRequest {
  form_id: number;
  // a signed prefilled link's token (T2.2.7)
  prefill?: string | null;
  // who and which branch it's about, when the form asks (T2.5.1)
  subject_employee_id?: number | null;
  subject_unit_id?: number | null;
}

export type SubjectMode = "off" | "optional" | "required";

// What the form asks about the subject and what is set (T2.5.1)
export interface RespondentSubject {
  employee: SubjectMode;
  unit: SubjectMode;
  employee_id: number | null;
  unit_id: number | null;
  employee_name: string | null;
  unit_name: string | null;
  // set by a signed link: can't be changed
  locked: boolean;
}

export interface SubjectOption {
  id: number;
  name: string;
  // an employee's unit, or a unit's type
  detail: string | null;
}

export interface SubmissionEdit {
  answers: Record<string, unknown>;
}

// The ending screen a response earned (T2.2.2)
export interface EndingRead {
  id: number;
  title: string;
  message?: string | null;
  redirect_url?: string | null;
  // the public link token of the form to send the respondent on to (T2.11.6)
  next_form_token?: string | null;
}

export interface SubmissionDraftUpdate {
  answers: Record<string, unknown>;
  // sent: replaces the picked subject (both parts; null clears one)
  subject?: { employee_id: number | null; unit_id: number | null };
}

export interface SubmissionFinalize {
  answers?: Record<string, unknown> | null;
  // the consent notice was ticked (T2.11.10)
  consent?: boolean;
  // the email receipt's language, when the form sets none (T2.11.11)
  locale?: string | null;
}

export interface SubmissionRead {
  id: number;
  form_id: number;
  status: SubmissionStatus;
  started_at: string;
  expires_at: string | null;
  submitted_at: string | null;
  attempt_number: number;
  results_revealed: boolean;
  score: number | null;
  customer_id: number | null;
  user_id: number | null;
  submitter_name: string | null;
  // the respondent may change it until then (owners only)
  editable_until?: string | null;
  edited_at?: string | null;
  // when the form's consent notice was accepted (T2.11.10)
  consent_accepted_at?: string | null;
  // on the response to submit only
  ending?: EndingRead | null;
  // an anonymous form stores nobody's id
  anonymous?: boolean;
  form_name?: string | null;
  // who and which branch it's about (T2.5.1)
  subject_employee_id?: number | null;
  subject_unit_id?: number | null;
  subject_source?: "link" | "picked" | null;
  subject_employee_name?: string | null;
  subject_unit_name?: string | null;
  // the score means something; an unscored questionnaire's is 0
  scored?: boolean;
  // its review (T2.10.13), for the form's reviewers only
  review?: ReviewRead | null;
  // what came of it, for its sender only; null for everyone else and when anonymous
  decision?: SubmissionDecision | null;
  // detail only: pickers' answers by field id, as named (T2.10.10)
  lookup_labels?: Record<string, string>;
}

// What the sender of a response is told about it: from its review or the
// approval of a workflow. Never who decided.
export interface SubmissionDecision {
  status: "pending" | "approved" | "rejected";
  // only when rejected
  reason: string | null;
  decided_at: string | null;
}

// A finished response's review (T2.10.13), for the form's reviewers.
export type ReviewStatus = "in_review" | "approved" | "rejected";
export const REVIEW_FILTERS = ["none", "in_review", "approved", "rejected", "overdue"] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];

export interface ReviewRead {
  status: ReviewStatus | null;
  assignee_id: number | null;
  assignee_name: string | null;
  due_at: string | null;
  overdue: boolean;
  reviewed_at: string | null;
  reviewed_by: number | null;
  reason: string | null;
  // an unfinished workflow with an approval holds it: the status is decided in Tasks
  by_workflow?: boolean;
}

/** Keys left out stay as they are; an assignee or due date sent as null is taken off. */
export interface ReviewUpdate {
  status?: ReviewStatus;
  assignee_id?: number | null;
  due_at?: string | null;
  reason?: string | null;
}

export interface SubmissionDetailField {
  id: number;
  order: number;
  type: string;
  is_required: boolean;
  score_weight: number;
  question?: string | null;
  options?: string[] | null;
  right_answer?: string | null;
  // a short answer's accepted answers, shown with the key (T2.10.5)
  accepted_answers?: string[] | null;
  // an explanation per option, shown with the key once results are revealed (T2.11.17)
  feedback?: Record<string, string> | null;
  help_text?: string | null;
  config?: QuestionConfig | null;
  // on a section the respondent's branching path skipped (finalized only)
  skipped?: boolean;
  // how it's graded on a scored form: by its answer key, by its answer's
  // points, or by a grader (E2.4); null when it isn't graded
  grading?: "key" | "points" | "manual" | null;
}

// How the score was reached (E2.4), revealed with the score. Older
// submissions may carry only total, sections and questions.
export interface SubmissionScores {
  total: number;
  // false: a questionnaire with scoring off
  scored?: boolean;
  sections: { id: number; score: number; weight: number; passed?: boolean }[];
  questions: { field_id: number; key: string | null; score: number; max: number }[];
  // the score from the answers, before a grader's override
  computed?: number | null;
  overridden?: boolean;
  band?: string | null;
  passed?: boolean | null;
  // answered questions waiting for a grader: not in the score yet
  pending?: number[];
  // questions whose points a grader entered
  manual?: number[];
}

export interface QuestionGrade {
  points?: number | null;
  comment?: string | null;
  // reviewers only
  by?: number | null;
  at?: string | null;
}

// What graders entered (T2.4.6). The override and who graded are for reviewers only.
export interface SubmissionGrading {
  questions?: Record<string, QuestionGrade>;
  override?: { score: number; reason: string; by?: number | null; at?: string | null } | null;
}

// PUT /submissions/{id}/grading: replaces everything graders entered
export interface GradingUpdate {
  questions: Record<string, { points: number | null; comment: string | null }>;
  override: { score: number; reason: string } | null;
}

// POST /submissions/grading/bulk (T2.11.16): several responses marked at once
export interface BulkGrading {
  items: { submission_id: number; questions: Record<string, { points: number | null; comment: string | null }> }[];
}

export interface BulkGradeResult {
  submission_id: number;
  ok: boolean;
  score: number | null;
  error: string | null;
  message: string | null;
}

export interface BulkGradingResponse {
  graded: number;
  failed: number;
  results: BulkGradeResult[];
}

export interface SubmissionDetail extends SubmissionRead {
  answers: Record<string, unknown> | null;
  // values from the prefilled link (reviewers only)
  hidden_fields?: Record<string, string> | null;
  scores?: SubmissionScores | null;
  grading?: SubmissionGrading | null;
  // the details a public respondent gave (reviewers only)
  contact?: { email: string; first_name: string; last_name: string; phone: string | null } | null;
  // the caller reviews the form's responses
  can_review?: boolean;
  // from starting to submitting; null when it wasn't timed
  duration_seconds?: number | null;
  // the caller may grade it by hand
  can_grade?: boolean;
  fields: SubmissionDetailField[];
  // the form's sections in order, when the questions are shown
  sections?: { id: number; title: string }[];
  media?: MediaLinks;
}

// The form as a respondent sees it, served through their own in-progress
// submission: no correct answers, no grading weights.
export interface RespondentField {
  id: number;
  question: string;
  type: FieldType;
  options?: string[] | null;
  order: number;
  help_text?: string | null;
  is_required: boolean;
  section_id?: number | null;
  // what rules call the question, and the rule that shows it (E2.3)
  key?: string | null;
  visible_if?: Rule | null;
  config?: QuestionConfig | null;
}

export interface RespondentSection {
  id: number;
  title: string;
  description?: string | null;
  order: number;
  next_section_id?: SectionTarget | null;
  // tried in order after the section; old branching comes as routes too
  routes?: SectionRoute[] | null;
}

export interface RespondentForm {
  id: number;
  name: string;
  description?: string | null;
  type: FormType;
  time_limit_minutes?: number | null;
  max_attempts?: number | null;
  fields: RespondentField[];
  sections?: RespondentSection[] | null;
  theme?: FormTheme | null;
  // links to the pictures the questions and the theme use, by file id
  media?: MediaLinks;
  // who the form is from (T2.10.16)
  brand?: import("@/dto/form/question-config").RespondentBrand | null;
  show_progress?: boolean;
  hide_question_numbers?: boolean;
  // a notice to tick before answering, and whether a copy of the answers is emailed
  consent?: { text: string; required: boolean } | null;
  email_receipt?: boolean;
  // one question per screen (T2.10.12)
  layout?: "classic" | "one_per_screen";
  anonymous?: boolean;
  // the prefilled link's hidden values that the form's rules read (E2.3)
  hidden?: Record<string, unknown>;
  // the signed-in respondent's unit and role ids, from their token, when the rules read them (T2.11.13)
  respondent?: Record<string, number>;
  // who and which branch the response is about, when the form asks (T2.5.1)
  subject?: RespondentSubject | null;
  // what was saved so far (or a prefilled link's starting answers)
  answers?: Record<string, unknown>;
  // how long a response can be changed after submitting, if at all
  edit_window_minutes?: number | null;
}
