"use client";

import { useTranslations } from "next-intl";

import type { FormField } from "@/dto/form/form-field";

const inputClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary";

// An explanation per option, kept with the answer key. Respondents read it
// only after submitting, and only when the form shows results.
export default function FeedbackEditor({
  field,
  onChange,
}: {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
}) {
  const t = useTranslations("builder.feedback");
  const options = (field.options ?? []).filter((o) => o.trim());
  if (options.length === 0) return null;
  const feedback = field.scoring?.feedback ?? {};

  const set = (option: string, text: string) => {
    const next: Record<string, string> = {};
    for (const o of options) if (o !== option && feedback[o]) next[o] = feedback[o];
    if (text) next[option] = text;
    onChange({ scoring: Object.keys(next).length ? { ...(field.scoring ?? {}), feedback: next } : null });
  };

  return (
    <div className="flex flex-col gap-2 sm:col-span-2" data-testid="feedback-editor">
      <span className="text-xs text-muted-foreground">{t("title")}</span>
      <span className="text-xs text-muted-foreground">{t("hint")}</span>
      {options.map((o) => (
        <label key={o} className="flex flex-col gap-1">
          <span className="text-xs text-foreground" dir="auto">{o}</span>
          <textarea
            rows={2}
            maxLength={1000}
            dir="auto"
            value={feedback[o] ?? ""}
            onChange={(e) => set(o, e.target.value)}
            placeholder={t("placeholder")}
            aria-label={t("for", { option: o })}
            className={inputClass}
          />
        </label>
      ))}
    </div>
  );
}
