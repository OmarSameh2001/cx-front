"use client";

import { useState } from "react";
import { Asterisk } from "lucide-react";
import { useTranslations } from "next-intl";
import type { FormField } from "@/dto/form/form-field";
import type { Rule } from "@/utils/rules/engine";
import { readableBefore, starterRule } from "@/utils/form/conditions";
import ConditionEditor from "./condition-editor";
import { useLogicScope } from "./logic-context";

// "Required only if…" (T2.11.14): the question's config.required_if rule,
// written like a show/hide rule and reading the same things. It counts only
// while the question is shown, and is unused while it is always required.
export default function RequiredIfEditor({
  field,
  isActive,
  locked,
  onChange,
}: {
  field: FormField;
  isActive?: boolean;
  locked?: boolean;
  onChange: (patch: Partial<FormField>) => void;
}) {
  const t = useTranslations("builder.logic");
  const scope = useLogicScope();
  const [open, setOpen] = useState(false);
  const rule = field.config?.required_if ?? null;
  const hasRule = rule != null;

  if (!scope.enabled || field.is_required || (!isActive && !hasRule)) return null;

  const setRule = (next: Rule | null) => onChange({ config: { ...(field.config ?? {}), required_if: next } });

  if (!hasRule && !open) {
    if (locked) return null;
    return (
      <div className="pt-3 border-t border-border">
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            const questions = readableBefore(scope.sections, scope.fields, field);
            const starter = starterRule(questions, scope.hiddenFields, scope.units.map((u) => u.id), true);
            if (starter) setRule(starter);
          }}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent"
        >
          <Asterisk className="h-3.5 w-3.5" />
          {t("addRequiredIf")}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 pt-3 border-t border-border" data-testid="required-if">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">
          <Asterisk className="h-3.5 w-3.5" />
          {t("requiredIf")}
        </span>
        {!locked && (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setRule(null);
            }}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent"
          >
            {t("removeRequiredIf")}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("requiredIfHint")}</p>
      <ConditionEditor
        rule={rule}
        questions={readableBefore(scope.sections, scope.fields, field)}
        disabled={locked}
        onChange={setRule}
      />
    </div>
  );
}
