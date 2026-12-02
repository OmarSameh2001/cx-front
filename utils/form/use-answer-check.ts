"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { showErrorToast } from "@/utils/toaster/toaster";
import { answerProblem, firstProblem, showQuestion, type AnswerProblem, type CheckedField } from "./answer-check";

/**
 * Checking answers before a respondent moves on. A question says what's
 * wrong only once its page has been checked, and stops saying it as soon as
 * the answer is fixed.
 */
export function useAnswerCheck<F extends CheckedField & { question: string; section_id?: number | null }>() {
  const t = useTranslations("validation.answer");
  const te = useTranslations("exam");
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());

  /** What to show on a question now. */
  function problemOf(field: CheckedField, value: unknown): AnswerProblem | null {
    return checked.has(field.id) ? answerProblem(field, value) : null;
  }

  /**
   * True when these questions (in the order shown) can be sent. Otherwise
   * says what to fix and takes the respondent there: `goTo` opens the page
   * the question is on.
   */
  function check(fields: F[], answers: Record<string, unknown>, goTo?: (sectionId: number) => void): boolean {
    setChecked((prev) => new Set([...prev, ...fields.map((f) => f.id)]));
    const found = firstProblem(fields, answers);
    if (!found) return true;
    const { field, problem } = found;
    const missing = problem.key === "required" || problem.key === "everyRow";
    showErrorToast(
      missing ? te("pleaseAnswer", { question: field.question }) : t("checkAnswer", { question: field.question })
    );
    if (goTo && field.section_id != null) goTo(field.section_id);
    showQuestion(field.id);
    return false;
  }

  return { check, problemOf };
}
