"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useTranslations } from "next-intl";
import type { FormField } from "@/dto/form/form-field";
import { readableBefore, starterRule } from "@/utils/form/conditions";
import ConditionEditor from "./condition-editor";
import { useLogicScope } from "./logic-context";

// "Show this question only if…" (T2.3.1): the question's visible_if rule,
// reading the questions before it and the form's hidden fields.
export default function VisibilityEditor({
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
  // open without a rule yet: the conditions are being set up
  const [open, setOpen] = useState(false);
  const hasRule = field.visible_if != null;

  if (!scope.enabled || (!isActive && !hasRule)) return null;
  const questions = readableBefore(scope.sections, scope.fields, field);

  if (!hasRule && !open) {
    if (locked) return null;
    return (
      <div className="pt-3 border-t border-border">
        <button
          type="button"
          onClick={() => {
            // start from one condition on the question just before
            setOpen(true);
            const rule = starterRule(questions, scope.hiddenFields);
            if (rule) onChange({ visible_if: rule });
          }}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent"
        >
          <Eye className="h-3.5 w-3.5" />
          {t("addShowIf")}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 pt-3 border-t border-border">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">
          <Eye className="h-3.5 w-3.5" />
          {t("showIf")}
        </span>
        {!locked && (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onChange({ visible_if: null });
            }}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent"
          >
            <EyeOff className="h-3.5 w-3.5" />
            {t("removeShowIf")}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("showIfHint")}</p>
      <ConditionEditor
        rule={field.visible_if}
        questions={questions}
        disabled={locked}
        onChange={(rule) => onChange({ visible_if: rule })}
      />
    </div>
  );
}
