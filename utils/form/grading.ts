import type { FormScoring, FormSection, FormType } from "@/dto/form/form";
import { validRightAnswer, type FieldType, type FormField } from "@/dto/form/form-field";
import type { QuestionConfig } from "@/dto/form/question-config";
import { pointRange } from "@/dto/form/question-config";

// The backend's default section weight; it must stay above 0.
export const DEFAULT_SECTION_WEIGHT = 1;

// How the backend grades each type (cx-api modules/submissions/service.py
// grade_kind): against an answer key, by the answer's points, or by a grader.
const KEY_TYPES = new Set<string>([
  "single_choice", "multi_choice", "boolean", "dropdown", "text", "choice_grid", "checkbox_grid", "ranking",
]);
export const POINT_TYPES = new Set<string>(["scale", "rating", "nps", "likert"]);
// a short answer without a reference answer is graded by hand too
const MANUAL_TYPES = new Set<string>(["long_text", "file"]);

export function isGradable(type: string): boolean {
  return KEY_TYPES.has(type) || POINT_TYPES.has(type) || MANUAL_TYPES.has(type);
}

export function hasAnswerKey(type: string): boolean {
  return KEY_TYPES.has(type);
}

export function isGradedByHand(type: string, rightAnswer?: string | null, accepted?: string[] | null): boolean {
  return MANUAL_TYPES.has(type) || (type === "text" && !rightAnswer?.trim() && !accepted?.length);
}

// the questions answered from a list of options: each option can carry feedback (T2.11.17)
export const FEEDBACK_TYPES = new Set(["single_choice", "multi_choice", "dropdown", "image_choice"]);

// the feedback that still belongs to an option the question has
function feedbackThatFits(f: FormField): FormField["scoring"] {
  const options = new Set(f.options ?? []);
  const kept = Object.fromEntries(Object.entries(f.scoring?.feedback ?? {}).filter(([o, text]) => options.has(o) && text.trim()));
  const count = Object.keys(kept).length;
  if (!count) return null;
  return count === Object.keys(f.scoring?.feedback ?? {}).length ? f.scoring : { feedback: kept };
}

// what a short answer's scoring holds: its accepted answers (T2.10.5)
function acceptedThatFit(f: FormField): FormField["scoring"] {
  const accepted = (f.scoring?.accepted ?? []).map((a) => a.trim()).filter(Boolean);
  if (!accepted.length) return null;
  return accepted.length === f.scoring?.accepted?.length && !f.scoring?.points ? f.scoring : { accepted };
}

/** Exams always are; a questionnaire when its "scored" switch is on (T2.4.1). */
export function isScored(formType: FormType, scoring?: Pick<FormScoring, "enabled"> | null): boolean {
  return formType === "exam" || !!scoring?.enabled;
}

/**
 * Points per answer when none are set, low to high, as the backend counts
 * them: a scale point, the stars given, the NPS score, or a Likert column's
 * position from 1. Null for other types.
 */
export function defaultPoints(type: FieldType, config: QuestionConfig | null | undefined): number[] | null {
  if (type === "likert") {
    const columns = config?.columns?.length ?? 0;
    return columns > 0 ? Array.from({ length: columns }, (_, i) => i + 1) : null;
  }
  if (type !== "scale" && type !== "rating" && type !== "nps") return null;
  const [low, high] = pointRange(type, config);
  return Array.from({ length: high - low + 1 }, (_, i) => low + i);
}

// A Likert question's reversed statements that it still has (rows renamed
// or removed since); the same object when nothing changes.
function pointsThatFit(f: FormField): FormField["scoring"] {
  const scoring = f.scoring ?? null;
  if (f.type !== "likert" || !scoring?.reverse_rows?.length) return scoring;
  const rows = new Set(f.config?.rows ?? []);
  const kept = scoring.reverse_rows.filter((r) => rows.has(r));
  return kept.length === scoring.reverse_rows.length ? scoring : { ...scoring, reverse_rows: kept };
}

// the builder message (messages/<locale>/builder.json) saying what was cleared
export function gradingClearedMessage(formType: FormType): "gradingClearedExam" | "gradingClearedQuestionnaire" {
  return formType === "exam" ? "gradingClearedExam" : "gradingClearedQuestionnaire";
}

/**
 * Exam questions are never required: a timed exam auto-submits whatever was
 * answered when time runs out, and the backend would reject that submit if a
 * required question were blank. Blanks simply score 0.
 */
export function withExamRules<F extends { is_required: boolean }>(formType: FormType, fields: F[]): F[] {
  return formType === "exam" ? fields.map((f) => (f.is_required ? { ...f, is_required: false } : f)) : fields;
}

/**
 * Grading (correct answers, question scores and points, section weights)
 * only applies to scored forms: exams, and questionnaires with scoring on.
 * An unscored form has it all reset; a scored one only drops correct answers
 * that no longer match their options and points on types that have none.
 * `changed` tells the caller whether anything was reset.
 */
export function cleanGrading(
  formType: FormType,
  scored: boolean,
  sections: FormSection[],
  fields: FormField[]
): { sections: FormSection[]; fields: FormField[]; changed: boolean } {
  let changed = false;

  const nextFields = fields.map((f) => {
    const right_answer = scored ? validRightAnswer(f.type, f.options, f.right_answer, f.config) : undefined;
    const score_weight = scored ? f.score_weight : 0;
    const scoring = !scored ? null : POINT_TYPES.has(f.type) ? pointsThatFit(f) : f.type === "text" ? acceptedThatFit(f) : FEEDBACK_TYPES.has(f.type) ? feedbackThatFits(f) : null;
    if (right_answer === f.right_answer && score_weight === f.score_weight && scoring === (f.scoring ?? null)) return f;
    // points dropping off a type that never had them isn't worth a notice
    if (right_answer !== f.right_answer || score_weight !== f.score_weight || f.scoring) changed = true;
    return { ...f, right_answer, score_weight, scoring };
  });

  const nextSections = sections.map((s) => {
    if (scored || s.score_weight === DEFAULT_SECTION_WEIGHT) return s;
    changed = true;
    return { ...s, score_weight: DEFAULT_SECTION_WEIGHT };
  });

  return {
    sections: changed ? nextSections : sections,
    fields: changed || nextFields.some((f, i) => f !== fields[i]) ? nextFields : fields,
    changed,
  };
}
