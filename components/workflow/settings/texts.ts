"use client";

import { useTranslations } from "next-intl";
import type { FormField } from "@/dto/form/form-field";
import type { UnitType } from "@/dto/unit/unit";
import type { WorkflowNode } from "@/dto/workflow/document";
import type { OtherSource } from "@/utils/form/conditions";
import { OTHER } from "@/utils/form/logic";
import { stepNames } from "@/utils/workflow/document-edit";
import { useSettings } from "./settings-context";
import type { SUBMISSION_STATUSES, SourceInfo } from "./sources";

/** What each step is called, by its id: the same names as on the canvas. Give it every step, as they are numbered. */
export function useStepNames() {
  const t = useTranslations("workflows.nodeType");
  return (nodes: WorkflowNode[]) => stepNames({ nodes }, t);
}

/** "Q3. How many days?", numbered in the order the form asks. */
export function useQuestionLabel() {
  const t = useTranslations("builder.logic");
  const { questions } = useSettings();
  return (q: FormField) =>
    t("questionOption", { number: questions.findIndex((x) => x.key === q.key) + 1, question: q.question.trim() || t("untitled") });
}

const FIXED_NAMES = {
  "submission.score": "score",
  "submission.status": "status",
  "submission.attempt_number": "attempt",
  "requester.unit": "requesterUnit",
  "requester.role": "requesterRole",
  "subject.id": "subjectEmployee",
  "subject.unit": "subjectUnit",
  "unit.id": "unit",
  "unit.type": "unitType",
} as const;

/** The sources of a step's rules, in the page's language. */
export function useSourceLabels() {
  const t = useTranslations("workflowSettings");
  const tLogic = useTranslations("builder.logic");
  const tStatus = useTranslations("submissions.status");
  const tUnit = useTranslations("organisation.unitTypes");
  const namesOf = useStepNames();

  const choiceLabel = (source: SourceInfo, value: string): string => {
    if (source.of === "decision") return t(`outcome.${value as "approved" | "rejected" | "done" | "completed"}`);
    if (source.path === "submission.status") return tStatus(value as (typeof SUBMISSION_STATUSES)[number]);
    if (source.path === "unit.type") return tUnit(value as UnitType);
    // a mapped answer's choices are the form's own words
    return value === OTHER ? t("otherAnswer") : value;
  };

  return (sources: SourceInfo[], nodes: WorkflowNode[]): OtherSource[] => {
    const names = namesOf(nodes);
    return sources.map((s) => ({
      path: s.path,
      kind: s.kind,
      label:
        s.of === "field"
          ? t("source.field", { name: s.name })
          : s.of === "decision"
            ? t("source.decision", { step: names[s.name] })
            : s.of === "row"
              ? s.question === undefined
                ? t("source.rowItself", { step: names[s.name] })
                : s.row === undefined
                  ? t("source.row", { step: names[s.name], column: s.question })
                  : t("source.rowLinked", { step: names[s.name], link: s.row, column: s.question })
            : s.of === "answer"
              ? t(s.row === undefined ? "source.answer" : "source.answerRow", {
                  step: names[s.name], question: s.question?.trim() || tLogic("untitled"), row: s.row ?? "",
                })
            : t(`source.${FIXED_NAMES[s.path as keyof typeof FIXED_NAMES]}`),
      ...(s.values && { choices: s.values.map((value) => ({ value, label: choiceLabel(s, value) })) }),
    }));
  };
}
