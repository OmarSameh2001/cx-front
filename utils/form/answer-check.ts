import { isDisplayType, isGridType } from "@/dto/form/form-field";
import type { QuestionConfig } from "@/dto/form/question-config";
import { isAnswerMissing, isIncomplete } from "./branching";
import { plainDigits } from "./digits";

// What can be wrong with a typed answer, checked in the browser so a
// respondent hears about it on the question, in the page's language. The API
// makes the same checks (cx-api modules/submissions/answer_rules.py), and is
// the one that decides.

export interface CheckedField {
  id: number;
  type: string;
  is_required: boolean;
  config?: QuestionConfig | null;
}

export type AnswerProblem = {
  // the message: validation.answer.<key>
  key:
    | "required"
    | "everyRow"
    | "number"
    | "whole"
    | "min"
    | "max"
    | "decimals"
    | "step"
    | "email"
    | "phone"
    | "date"
    | "time"
    | "tooLong";
  values?: Record<string, string | number>;
};

const MAX_TEXT_LENGTH = 5000;
const MAX_LONG_TEXT_LENGTH = 20000;
const MAX_SHORT_LENGTH = 255;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const PHONE = /^\+?[0-9 ()\-.]{3,32}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

// Why an answer that was given can't be one, or null. Choices and points
// come from a fixed set, so only what is typed is checked.
function typedProblem(field: CheckedField, value: unknown): AnswerProblem | null {
  const config = field.config ?? {};
  switch (field.type) {
    case "number":
    case "currency":
    case "slider": {
      const n = asNumber(value);
      if (n === null) return { key: "number" };
      if (field.type === "currency" && Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { key: "decimals" };
      if (field.type === "number" && config.integer_only && !Number.isInteger(n)) return { key: "whole" };
      const min = config.min ?? (field.type === "currency" ? 0 : null);
      const max = config.max ?? null;
      if (min != null && n < min) return { key: "min", values: { min } };
      if (max != null && n > max) return { key: "max", values: { max } };
      if (field.type === "slider") {
        const step = config.step ?? 1;
        const steps = (n - (config.min ?? 0)) / step;
        if (Math.abs(steps - Math.round(steps)) > 1e-6) return { key: "step", values: { step } };
      }
      return null;
    }
    case "email":
      return typeof value === "string" && value.length <= MAX_SHORT_LENGTH && EMAIL.test(value.trim())
        ? null
        : { key: "email" };
    case "phone_number":
      return typeof value === "string" && PHONE.test(plainDigits(value)) ? null : { key: "phone" };
    case "date":
      return typeof value === "string" && DATE.test(value) ? null : { key: "date" };
    case "time":
      return typeof value === "string" && TIME.test(value) ? null : { key: "time" };
    case "text":
    case "long_text": {
      const max = field.type === "text" ? MAX_TEXT_LENGTH : config.max_length ?? MAX_LONG_TEXT_LENGTH;
      // counted as the API counts: one per character, not per UTF-16 unit
      return typeof value === "string" && [...value].length > max ? { key: "tooLong", values: { max } } : null;
    }
    default:
      return null;
  }
}

/** Why this question can't be sent as it is, or null. */
export function answerProblem(field: CheckedField, value: unknown): AnswerProblem | null {
  if (isDisplayType(field.type)) return null;
  if (field.is_required && isIncomplete(field, value)) {
    return { key: isGridType(field.type) && !isAnswerMissing(value) ? "everyRow" : "required" };
  }
  return isAnswerMissing(value) ? null : typedProblem(field, value);
}

/** The first question, in the order shown, that can't be sent as it is. */
export function firstProblem<F extends CheckedField>(
  fields: F[],
  answers: Record<string, unknown>
): { field: F; problem: AnswerProblem } | null {
  for (const field of fields) {
    const problem = answerProblem(field, answers[String(field.id)]);
    if (problem) return { field, problem };
  }
  return null;
}

/** The answers without those that aren't valid yet: what a timed attempt sends when time runs out. */
export function validAnswers(fields: CheckedField[], answers: Record<string, unknown>): Record<string, unknown> {
  const out = { ...answers };
  for (const field of fields) {
    const key = String(field.id);
    if (key in out && answerProblem({ ...field, is_required: false }, out[key])) out[key] = null;
  }
  return out;
}

export function questionElementId(fieldId: number): string {
  return `question-${fieldId}`;
}

/** Brings a question into view and puts the keyboard on its first control. */
export function showQuestion(fieldId: number): void {
  // after the page that holds it has rendered
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const card = document.getElementById(questionElementId(fieldId));
      if (!card) return;
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card
        .querySelector<HTMLElement>("input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])")
        ?.focus({ preventScroll: true });
    })
  );
}
