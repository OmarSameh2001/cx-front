export interface PublicFormField {
  id: number;
  question: string;
  type: string;
  options?: string[] | null;
  order: number;
  help_text?: string | null;
  is_required: boolean;
  section_id?: number | null;
  // what rules call the question, and the rule that shows it (E2.3)
  key?: string | null;
  visible_if?: import("@/utils/rules/engine").Rule | null;
  config?: import("@/dto/form/question-config").QuestionConfig | null;
}

export interface PublicForm {
  id: number;
  name: string;
  description: string | null;
  type: string;
  fields: PublicFormField[];
  sections?: import("@/dto/submission/submission").RespondentSection[] | null;
  theme?: import("@/dto/form/question-config").FormTheme | null;
  // links to the pictures the questions and the theme use, by file id
  media?: import("@/dto/form/question-config").MediaLinks;
  // E2.2: outside its dates the form comes without questions
  availability?: "open" | "not_yet_open" | "closed";
  opens_at?: string | null;
  closes_at?: string | null;
  closed_message?: string | null;
  // no contact details are asked for
  anonymous?: boolean;
  allow_resume?: boolean;
  show_progress?: boolean;
  edit_window_minutes?: number | null;
  // show this widget and send its answer as captcha_token
  captcha?: CaptchaWidget | null;
  // send back with the response, so it keeps the order shown
  attempt?: string | null;
  // a prefilled link's starting answers
  prefill_answers?: Record<string, unknown>;
  // its hidden values that the form's rules read (E2.3)
  hidden?: Record<string, unknown>;
}

export interface CaptchaWidget {
  provider: string;
  site_key: string;
}

// What every public write may carry besides the answers
export interface PublicRespondentExtras {
  prefill?: string | null;
  attempt?: string | null;
  device_id?: string | null;
  captcha_token?: string | null;
}

export interface PublicDraftCustomer {
  email?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  phone?: string | null;
}

export interface PublicDraftSave extends PublicRespondentExtras {
  customer?: PublicDraftCustomer | null;
  answers: Record<string, unknown>;
}

export interface PublicDraftRead {
  // the resume link is the form's link with ?resume=<resume_token>
  resume_token: string;
  expires_at: string;
}

export interface PublicDraft {
  form: PublicForm;
  answers: Record<string, unknown>;
  customer?: PublicDraftCustomer | null;
  expires_at?: string | null;
}

export interface PublicResponse {
  form: PublicForm;
  answers: Record<string, unknown>;
  editable_until: string;
}

export interface PublicCustomer {
  email: string;
  first_name: string;
  last_name: string;
  phone?: string | null;
}

export interface PublicSubmitRequest extends PublicRespondentExtras {
  // left out on anonymous forms
  customer?: PublicCustomer | null;
  answers: Record<string, unknown>;
  // finishes this saved draft
  resume_token?: string | null;
}

export interface PublicSubmitResponse {
  submission_id: number;
  ending?: import("@/dto/submission/submission").EndingRead | null;
  // change the response with ?edit=<edit_token> until editable_until
  edit_token?: string | null;
  editable_until?: string | null;
}
