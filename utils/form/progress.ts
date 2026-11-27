import { isDisplayType } from "@/dto/form/form-field";
import { isAnswerMissing } from "./branching";

interface ProgressField {
  id: number;
  type: string;
}

/**
 * The share of questions answered (0 to 1) among those the respondent's
 * answers lead to so far: the questions `shown` by the form's logic (every
 * question when null). Answers can change the path, so the bar may jump
 * either way when a question appears or a section is skipped.
 */
export function progressOf(
  fields: ProgressField[],
  answers: Record<string, unknown>,
  shown?: Set<number> | null
): number {
  const inPlay = fields.filter((f) => !isDisplayType(f.type) && (shown == null || shown.has(f.id)));
  if (inPlay.length === 0) return 0;
  const answered = inPlay.filter((f) => !isAnswerMissing(answers[String(f.id)])).length;
  return answered / inPlay.length;
}
