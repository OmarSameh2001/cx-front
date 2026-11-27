import { isDisplayType } from "@/dto/form/form-field";
import { isAnswerMissing, orderedSections } from "./branching";

interface ProgressField {
  id: number;
  type: string;
  section_id?: number | null;
}

interface ProgressSection {
  id: number;
  order?: number | null;
}

/**
 * The share of questions answered (0 to 1) among those still on the
 * respondent's way: every question when the form has no sections, else the
 * sections on the path so far plus every section after the current one
 * (branching may still skip some, so the bar can jump forward, never back
 * for answers given).
 */
export function progressOf(
  fields: ProgressField[],
  answers: Record<string, unknown>,
  sections?: ProgressSection[] | null,
  path?: number[]
): number {
  let inPlay = fields.filter((f) => !isDisplayType(f.type));
  if (sections && sections.length > 0 && path && path.length > 0) {
    const ordered = orderedSections(sections);
    const current = path[path.length - 1];
    const at = ordered.findIndex((s) => s.id === current);
    const ahead = new Set(ordered.slice(Math.max(0, at)).map((s) => s.id));
    const onWay = new Set([...path, ...ahead]);
    inPlay = inPlay.filter((f) => f.section_id == null || onWay.has(f.section_id));
  }
  if (inPlay.length === 0) return 0;
  const answered = inPlay.filter((f) => !isAnswerMissing(answers[String(f.id)])).length;
  return answered / inPlay.length;
}
