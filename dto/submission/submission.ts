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
}

export interface SubmissionDraftUpdate {
  answers: Record<string, unknown>;
}

export interface SubmissionFinalize {
  answers?: Record<string, unknown> | null;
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
  // on the response to submit only
  ending?: EndingRead | null;
  // an anonymous form stores nobody's id
  anonymous?: boolean;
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
  help_text?: string | null;
  config?: QuestionConfig | null;
  // on a section the respondent's branching path skipped (finalized only)
  skipped?: boolean;
}

export interface SubmissionDetail extends SubmissionRead {
  answers: Record<string, unknown> | null;
  // values from the prefilled link (reviewers only)
  hidden_fields?: Record<string, string> | null;
  fields: SubmissionDetailField[];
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
  show_progress?: boolean;
  anonymous?: boolean;
  // the prefilled link's hidden values that the form's rules read (E2.3)
  hidden?: Record<string, unknown>;
}
