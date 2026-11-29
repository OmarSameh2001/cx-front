"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import type { QuestionScoring } from "@/dto/form/form";
import type { FormField } from "@/dto/form/form-field";
import { defaultPoints } from "@/utils/form/grading";

const inputClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary";

// "0, 1, 2.5" -> [0, 1, 2.5]; null when any part isn't a number of 0 or more
function parsePoints(text: string): number[] | null {
  const parts = text.split(/[,،\s]+/).filter(Boolean);
  const values = parts.map(Number);
  return values.every((v) => Number.isFinite(v) && v >= 0) ? values : null;
}

// stored without its defaults, like the API keeps it
function compact(scoring: QuestionScoring): QuestionScoring | null {
  const out: QuestionScoring = {};
  if (scoring.points?.length) out.points = scoring.points;
  if (scoring.reverse) out.reverse = true;
  if (scoring.reverse_rows?.length) out.reverse_rows = scoring.reverse_rows;
  return Object.keys(out).length ? out : null;
}

// Points per answer for a scale, rating, NPS or Likert question (T2.4.2):
// custom points from the low end up, reverse scoring, and Likert statements
// scored the other way round.
export default function PointsEditor({
  field,
  onChange,
}: {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
}) {
  const t = useTranslations("builder.pointsEditor");
  const scoring = field.scoring ?? {};
  const defaults = defaultPoints(field.type, field.config) ?? [];
  const [text, setText] = useState(() => (scoring.points ?? []).join(", "));
  const [invalid, setInvalid] = useState(false);
  const set = (patch: Partial<QuestionScoring>) => onChange({ scoring: compact({ ...scoring, ...patch }) });
  const wrongCount = !!scoring.points?.length && scoring.points.length !== defaults.length;
  const rows = field.type === "likert" ? field.config?.rows ?? [] : [];
  const reversedRows = new Set(scoring.reverse_rows ?? []);

  const commit = () => {
    if (!text.trim()) {
      setInvalid(false);
      set({ points: null });
      return;
    }
    const points = parsePoints(text);
    setInvalid(points == null || Math.max(...points) <= 0);
    if (points != null && Math.max(...points) > 0) set({ points });
  };

  return (
    <div className="flex flex-col gap-3 sm:col-span-2">
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t("points")}</span>
        <input
          type="text"
          inputMode="decimal"
          dir="ltr"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          placeholder={defaults.join(", ")}
          className={inputClass}
        />
        <span className={["text-xs", invalid || wrongCount ? "text-destructive" : "text-muted-foreground"].join(" ")}>
          {invalid
            ? t("pointsInvalid")
            : wrongCount
            ? t("pointsCount", { count: defaults.length })
            : t("pointsHint", { count: defaults.length })}
        </span>
      </label>
      <label className="flex items-start gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={!!scoring.reverse}
          onChange={(e) => set({ reverse: e.target.checked })}
          className="h-4 w-4 mt-0.5 accent-primary"
        />
        <span className="flex flex-col">
          <span className="text-sm text-foreground">{t("reverse")}</span>
          <span className="text-xs text-muted-foreground">{t("reverseHint")}</span>
        </span>
      </label>
      {rows.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("reverseRows")}</span>
          {rows.map((row) => (
            <label key={row} className="flex items-center gap-2 cursor-pointer text-sm text-foreground">
              <input
                type="checkbox"
                checked={reversedRows.has(row)}
                onChange={(e) =>
                  set({
                    reverse_rows: e.target.checked
                      ? [...reversedRows, row]
                      : [...reversedRows].filter((r) => r !== row),
                  })
                }
                className="h-4 w-4 accent-primary"
              />
              <span className="truncate">{row}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
