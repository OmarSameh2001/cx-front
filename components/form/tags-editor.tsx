"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";

import { isDisplayType, type FormField } from "@/dto/form/form-field";
import { MAX_TAG_LENGTH, MAX_TAGS, METRIC_TAGS, cleanTag, fitsMetric, isMetricTag } from "@/utils/form/tags";

// A question's tags (T2.7.3): the metrics it feeds (NPS, CSAT, CES) and free
// labels for finding it in the results. Respondents never see them.
export default function TagsEditor({
  field,
  isActive,
  onChange,
}: {
  field: FormField;
  isActive?: boolean;
  onChange: (patch: Partial<FormField>) => void;
}) {
  const t = useTranslations("builder.tags");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<"bad" | "tooMany" | null>(null);

  const tags = field.tags ?? [];
  if (isDisplayType(field.type) || (!isActive && tags.length === 0)) return null;

  const metrics = METRIC_TAGS.filter((m) => fitsMetric(m, field.type, field.config));
  const free = tags.filter((tag) => !isMetricTag(tag));
  const set = (next: string[]) => onChange({ tags: next.length > 0 ? next : null });

  function add() {
    if (!text.trim()) return;
    const tag = cleanTag(text);
    if (!tag || (isMetricTag(tag) && !metrics.includes(tag))) return setProblem("bad");
    if (tags.length >= MAX_TAGS && !tags.includes(tag)) return setProblem("tooMany");
    if (!tags.includes(tag)) set([...tags, tag]);
    setText("");
    setProblem(null);
  }

  return (
    <div className="flex flex-col gap-2 pt-3 border-t border-border" onClick={(e) => e.stopPropagation()}>
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("title")}</span>
      <div className="flex flex-wrap items-center gap-2">
        {metrics.map((metric) => {
          const on = tags.includes(metric);
          return (
            <button
              key={metric}
              type="button"
              aria-pressed={on}
              title={t(`metric.${metric}`)}
              onClick={() => set(on ? tags.filter((x) => x !== metric) : [...tags, metric])}
              className={[
                "px-2.5 py-1 rounded-full text-xs border transition-colors",
                on
                  ? "bg-primary text-primary-foreground border-primary hover:bg-primary/90"
                  : "bg-background text-foreground border-border hover:bg-accent",
              ].join(" ")}
            >
              {metric.toUpperCase()}
            </button>
          );
        })}
        {free.map((tag) => (
          <span key={tag} className="inline-flex items-center gap-1 ps-2.5 pe-1 py-1 rounded-full text-xs border border-border bg-muted text-foreground">
            {tag}
            <button
              type="button"
              onClick={() => set(tags.filter((x) => x !== tag))}
              aria-label={t("remove", { tag })}
              className="p-0.5 rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </span>
        ))}
        {tags.length < MAX_TAGS && (
          <input
            value={text}
            maxLength={MAX_TAG_LENGTH}
            onChange={(e) => {
              setText(e.target.value);
              setProblem(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                add();
              }
            }}
            onBlur={add}
            placeholder={t("add")}
            aria-label={t("add")}
            className="w-32 px-2.5 py-1 rounded-full border border-border bg-background text-xs text-foreground outline-none focus:border-primary"
          />
        )}
      </div>
      {problem && <p className="text-xs text-destructive">{t(problem, { max: MAX_TAGS })}</p>}
      {isActive && metrics.length > 0 && <p className="text-xs text-muted-foreground">{t("hint")}</p>}
    </div>
  );
}
