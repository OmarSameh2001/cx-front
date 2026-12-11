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
  // who the form is from (T2.10.16)
  brand?: import("@/dto/form/question-config").RespondentBrand | null;
  // E2.2: outside its dates the form comes without questions
  availability?: "open" | "not_yet_open" | "closed";
  opens_at?: string | null;
  closes_at?: string | null;
  closed_message?: string | null;
  // no contact details are asked for
  anonymous?: boolean;
  allow_resume?: boolean;
  show_progress?: boolean;
  hide_question_numbers?: boolean;
  // a notice to tick before answering (T2.11.10), and whether a copy of the
  // answers is emailed (T2.11.11)
  consent?: { text: string; required: boolean } | null;
  email_receipt?: boolean;
  // one question per screen (T2.10.12)
  layout?: "classic" | "one_per_screen";
  // the language to show the page in; auto: the respondent's own (T2.8.1)
  language?: string;
  edit_window_minutes?: number | null;
  // show this widget and send its answer as captcha_token
  captcha?: CaptchaWidget | null;
  // send back with the response, so it keeps the order shown
  attempt?: string | null;
  // send back with the response, so answering it is timed (T2.7.1)
  started?: string | null;
  // a prefilled link's starting answers
  prefill_answers?: Record<string, unknown>;
  // its hidden values that the form's rules read (E2.3)
  hidden?: Record<string, unknown>;
  // always empty: a public link has no unit or role (T2.11.13)
  respondent?: Record<string, number>;
  // who and which branch the link says the response is about (T2.5.1)
  subject?: { employee_name: string | null; unit_name: string | null } | null;
  // the form needs a branch or employee this link doesn't give
  subject_missing?: boolean;
  // a personal link's customer (T2.5.7): no details are asked for
  invite?: { first_name: string; answered: boolean; can_answer?: boolean } | null;
}

export interface CaptchaWidget {
  provider: string;
  site_key: string;
}

// What every public write may carry besides the answers
export interface PublicRespondentExtras {
  prefill?: string | null;
  // an assigned customer's personal link (T2.5.7)
  invite?: string | null;
  attempt?: string | null;
  started?: string | null;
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
  // the consent notice was ticked (T2.11.10)
  consent?: boolean;
  // the email receipt's language, when the form sets none (T2.11.11)
  locale?: string | null;
}

export interface PublicSubmitResponse {
  submission_id: number;
  ending?: import("@/dto/submission/submission").EndingRead | null;
  // change the response with ?edit=<edit_token> until editable_until
  edit_token?: string | null;
  editable_until?: string | null;
}
