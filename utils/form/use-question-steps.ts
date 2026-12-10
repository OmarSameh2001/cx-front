"use client";

import { useCallback, useMemo, useState } from "react";
import { isDisplayType } from "@/dto/form/form-field";
import type { Path } from "./logic";

// One question per screen (T2.10.12). The steps follow the path the answers
// lead to (sections visited, questions shown), so they change as answers
// change. A display block (heading, text, picture, video) shows with the
// question after it; any left after the last question show with that one.

interface StepField {
  id: number;
  type: string;
  order: number;
  section_id?: number | null;
}

export interface QuestionStep<F> {
  question: F | null;
  before: F[];
  after: F[];
}

export function questionSteps<F extends StepField>(
  fields: F[],
  hasSections: boolean,
  logic: Path
): QuestionStep<F>[] {
  const shown = fields.filter((f) => logic.shown.has(f.id));
  const onPath = hasSections
    ? (logic.sections ?? []).flatMap((sid) => shown.filter((f) => f.section_id === sid).sort((a, b) => a.order - b.order))
    : [...shown].sort((a, b) => a.order - b.order);
  const steps: QuestionStep<F>[] = [];
  let pending: F[] = [];
  for (const f of onPath) {
    if (isDisplayType(f.type)) {
      pending.push(f);
      continue;
    }
    steps.push({ question: f, before: pending, after: [] });
    pending = [];
  }
  if (pending.length) {
    if (steps.length) steps[steps.length - 1].after = pending;
    else steps.push({ question: null, before: pending, after: [] });
  }
  return steps;
}

export function useQuestionSteps<F extends StepField>(fields: F[], hasSections: boolean, logic: Path) {
  const steps = useMemo(() => questionSteps(fields, hasSections, logic), [fields, hasSections, logic]);
  const [wanted, setWanted] = useState(0);
  // the path can get shorter as answers change: never past its end
  const index = Math.max(0, Math.min(wanted, steps.length - 1));
  const step = steps[index] ?? { question: null, before: [], after: [] };
  // the same function on every render: the public page's loading effect
  // depends on it, and a new one each render re-ran that effect, which
  // fetched the form again and again and put back answers saved a moment
  // before, losing the one just given
  const restore = useCallback((at: number) => setWanted(Math.max(0, at)), []);
  return {
    steps,
    index,
    step,
    isFirst: index === 0,
    isLast: index >= steps.length - 1,
    next: () => setWanted(Math.min(index + 1, steps.length - 1)),
    back: () => setWanted(Math.max(index - 1, 0)),
    /** The step a question is on, e.g. to fix an answer on it. */
    goToField: (fieldId: number) => {
      const at = steps.findIndex((s) => s.question?.id === fieldId);
      if (at >= 0) setWanted(at);
    },
    /** Back to a saved place (a refresh), as far as the path still goes. */
    restore,
  };
}
