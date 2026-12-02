"use client";

import { Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";

import type { FormField } from "@/dto/form/form-field";
import { MAX_GRID_COLUMNS, MAX_GRID_ROWS } from "@/dto/form/question-config";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
  locked?: boolean;
}

function LabelList({
  title,
  items,
  min,
  max,
  placeholder,
  onChange,
  locked,
}: {
  title: string;
  items: string[];
  min: number;
  max: number;
  placeholder: (n: number) => string;
  onChange: (items: string[]) => void;
  locked?: boolean;
}) {
  const t = useTranslations("builder");
  return (
    <div className="flex flex-col gap-2 min-w-0">
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{title}</span>
      {items.map((item, i) => (
        <div key={i} className="flex items-center gap-2 group">
          <span className="w-5 text-end text-xs text-muted-foreground shrink-0">{i + 1}.</span>
          <input
            type="text"
            value={item}
            maxLength={255}
            onChange={(e) => onChange(items.map((v, j) => (j === i ? e.target.value : v)))}
            placeholder={placeholder(i + 1)}
            aria-label={placeholder(i + 1)}
            className="flex-1 min-w-0 bg-transparent border-b border-transparent hover:border-border focus:border-primary outline-none py-1 text-sm text-foreground"
          />
          {items.length > min && !locked && (
            <button
              type="button"
              onClick={() => onChange(items.filter((_, j) => j !== i))}
              aria-label={t("removeItem", { item: placeholder(i + 1) })}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100 text-muted-foreground hover:text-destructive transition"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ))}
      {items.length < max && !locked && (
        <button
          type="button"
          onClick={() => onChange([...items, placeholder(items.length + 1)])}
          className="flex items-center gap-2 text-sm text-muted-foreground hover:text-primary mt-1 w-fit"
        >
          <Plus className="h-4 w-4" />
          {t("addItem", { item: title })}
        </button>
      )}
    </div>
  );
}

// Likert, choice grid and checkbox grid: statements (rows) answered on the
// same columns. Answers are kept by row and column text.
export default function GridField({ field, onChange, locked }: Props) {
  const t = useTranslations("builder");
  const rows = field.config?.rows ?? [];
  const columns = field.config?.columns ?? [];
  const set = (patch: { rows?: string[]; columns?: string[] }) =>
    onChange({ config: { ...(field.config ?? {}), rows, columns, ...patch } });
  const isLikert = field.type === "likert";

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <LabelList
          title={isLikert ? t("statements") : t("rows")}
          items={rows}
          min={1}
          max={MAX_GRID_ROWS}
          placeholder={(n) => (isLikert ? t("statement", { number: n }) : t("row", { number: n }))}
          onChange={(next) => set({ rows: next })}
          locked={locked}
        />
        <LabelList
          title={isLikert ? t("scalePoints") : t("columns")}
          items={columns}
          min={2}
          max={MAX_GRID_COLUMNS}
          placeholder={(n) => t("column", { number: n })}
          onChange={(next) => set({ columns: next })}
          locked={locked}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {field.type === "checkbox_grid" ? t("checkboxGridHint") : isLikert ? t("likertHint") : t("choiceGridHint")}
      </p>
    </div>
  );
}
