"use client";

import { useTranslations } from "next-intl";
import ConditionEditor from "@/components/form/logic/condition-editor";
import { RuleError, validateRule, type Rule } from "@/utils/rules/engine";
import { showErrorToast } from "@/utils/toaster/toaster";
import { SettingGroup } from "./controls";
import { useSettings } from "./settings-context";

/** The form builder's rule editor, reading what a workflow's rules may read. */
export function RuleEditor({
  anchor, label, hint, rule, onChange,
}: {
  anchor: string;
  label: string;
  hint?: string;
  rule: Rule | null;
  onChange: (rule: Rule | null) => void;
}) {
  const t = useTranslations("workflowSettings");
  const { questions, ruleScope, readOnly } = useSettings();
  const send = (next: Rule | null) => {
    try {
      validateRule(next);
    } catch (error) {
      if (!(error instanceof RuleError)) throw error;
      // refused by the API too; the editor goes back to the rule it was given
      showErrorToast(t("ruleTooBig"));
      return;
    }
    onChange(next);
  };
  return (
    <SettingGroup anchor={anchor} label={label} hint={hint}>
      <FormNote />
      <ConditionEditor rule={rule} onChange={send} questions={questions} disabled={readOnly} scope={ruleScope} />
    </SettingGroup>
  );
}

/** Said where questions are offered while the form's aren't there. */
export function FormNote() {
  const t = useTranslations("workflowSettings");
  const { formState } = useSettings();
  return formState === "known" ? null : <p className="text-xs text-muted-foreground">{t(`formState.${formState}`)}</p>;
}
