export interface PublicFormField {
  id: number;
  question: string;
  type: string;
  options?: string[] | null;
  order: number;
  help_text?: string | null;
  is_required: boolean;
  section_id?: number | null;
  branching?: Record<string, import("@/dto/form/form").SectionTarget> | null;
  config?: import("@/dto/form/question-config").QuestionConfig | null;
}

export interface PublicForm {
  id: number;
  name: string;
  description: string | null;
  type: string;
  fields: PublicFormField[];
  sections?: import("@/dto/form/form").FormSection[] | null;
  theme?: import("@/dto/form/question-config").FormTheme | null;
  // links to the pictures the questions and the theme use, by file id
  media?: import("@/dto/form/question-config").MediaLinks;
}

export interface PublicCustomer {
  email: string;
  first_name: string;
  last_name: string;
  phone?: string | null;
}

export interface PublicSubmitRequest {
  customer: PublicCustomer;
  answers: Record<string, unknown>;
}

export interface PublicSubmitResponse {
  submission_id: number;
}
