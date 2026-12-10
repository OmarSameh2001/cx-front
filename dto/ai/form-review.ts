import type { FormType } from "@/dto/form/form";

// POST /ai/forms/review (T2.10.14): the questions the builder holds, and what
// is wrong with their wording. Nothing is changed or saved.

export type ReviewIssueKind =
  | "leading"
  | "loaded"
  | "double_barrelled"
  | "duplicate"
  | "ambiguous"
  | "absolute"
  | "negative"
  | "reading_level"
  | "options"
  | "translation";

export interface FormReviewRequest {
  type: FormType;
  language?: string;
  questions: { key: string; type: string; question: string; options?: string[]; help_text?: string }[];
}

export interface ReviewIssue {
  question_key: string;
  kind: ReviewIssueKind;
  severity: "high" | "medium" | "low";
  message: string;
  suggestion?: string | null;
}

export interface FormReviewResponse {
  issues: ReviewIssue[];
}
