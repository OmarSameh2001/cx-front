"use client";

import { useState } from "react";
import { Lock, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, field as fieldClass, iconButton } from "@/components/workflow/canvas/styles";
import type { FilterOption } from "@/dto/results/results";
import type { SourceField, Value } from "@/dto/visualisation/dashboard";
import {
  isComplete, operatorsFor, takesList, takesNothing, type ConditionRow, type FilterRow, type Operator,
} from "@/utils/visualisation/filter-rows";
import { MultiPick, type PickOption } from "../dashboard/multi-pick";
import { useNames } from "../texts";

type Places = Record<"unit" | "branch" | "employee", FilterOption[]>;

const NAMES = {
  any_of: "anyOf", none_of: "noneOf", "==": "equals", "!=": "differs", "<": "less", "<=": "atMost", ">": "more", ">=": "atLeast",
  empty: "empty", not_empty: "notEmpty",
} as const satisfies Record<Operator, string>;

const MAX_ROWS = 20;

/** A condition of this field, still to be filled in. */
function newRow(field: SourceField): ConditionRow {
  const op = operatorsFor(field)[0];
  return { kind: "condition", field: field.field, op, value: takesList(op) ? [] : null };
}

/** Another operator, with the value when it takes the same kind. */
function withOperator(row: ConditionRow, op: Operator): ConditionRow {
  const isList = Array.isArray(row.value);
  if (takesNothing(op)) return { ...row, op, value: null };
  if (takesList(op)) return { ...row, op, value: isList ? row.value : [] };
  return { ...row, op, value: isList ? null : row.value };
}

/** The chart's own filters: rows that must all hold (T3.8.8). */
export function FilterRowsEditor({
  rows, onChange, fields, places,
}: {
  rows: FilterRow[];
  onChange: (next: FilterRow[]) => void;
  fields: SourceField[];
  places: Places;
}) {
  const t = useTranslations("visualisation.editor.filters");
  const { fieldName } = useNames();
  const usable = fields.filter((f) => operatorsFor(f).length > 0);
  const replace = (i: number, row: FilterRow) => onChange(rows.map((r, j) => (j === i ? row : r)));
  const operatorName = (field: SourceField, op: Operator) => {
    if (field.type === "date" && op === ">=") return t("operators.from");
    if (field.type === "date" && op === "<=") return t("operators.until");
    return t(`operators.${NAMES[op]}`);
  };

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm text-foreground">{t("title")}</legend>
      {rows.length > 1 && <p className="text-xs text-muted-foreground">{t("all")}</p>}
      {rows.map((row, i) => {
        const remove = (
          <button
            type="button"
            className={iconButton}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
            aria-label={t("remove", { number: i + 1 })}
            title={t("remove", { number: i + 1 })}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        );
        if (row.kind === "kept") {
          return (
            <div key={i} className="flex items-center gap-2 rounded-md border border-dashed border-border bg-muted p-2">
              <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t("kept")}</p>
              {remove}
            </div>
          );
        }
        const field = fields.find((f) => f.field === row.field);
        return (
          <div
            key={i}
            role="group"
            aria-label={t("row", { number: i + 1 })}
            className={`flex items-start gap-2 rounded-md border p-2 ${isComplete(row, field) ? "border-border" : "border-dashed border-destructive"}`}
          >
            <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
              <select
                value={row.field}
                onChange={(e) => {
                  const next = fields.find((f) => f.field === e.target.value);
                  if (next) replace(i, newRow(next));
                }}
                aria-label={t("field")}
                className={`${fieldClass} cursor-pointer`}
              >
                {usable.map((f) => (
                  <option key={f.field} value={f.field}>
                    {fieldName(f.field, fields)}
                  </option>
                ))}
              </select>
              {field && (
                <select
                  value={row.op}
                  onChange={(e) => replace(i, withOperator(row, e.target.value as Operator))}
                  aria-label={t("operator")}
                  className={`${fieldClass} cursor-pointer`}
                >
                  {operatorsFor(field).map((op) => (
                    <option key={op} value={op}>
                      {operatorName(field, op)}
                    </option>
                  ))}
                </select>
              )}
              {field && !takesNothing(row.op) && (
                <div className="sm:col-span-2">
                  <ValueInput row={row} field={field} places={places} onChange={(value) => replace(i, { ...row, value })} />
                </div>
              )}
            </div>
            {remove}
          </div>
        );
      })}
      {rows.length < MAX_ROWS && usable.length > 0 && (
        <button type="button" className={`${button} self-start`} onClick={() => onChange([...rows, newRow(usable[0])])}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t("add")}
        </button>
      )}
    </fieldset>
  );
}

function ValueInput({
  row, field, places, onChange,
}: {
  row: ConditionRow;
  field: SourceField;
  places: Places;
  onChange: (value: Value | Value[]) => void;
}) {
  const t = useTranslations("visualisation.editor.filters");
  const tv = useTranslations("visualisation.values");
  const label = t("value");

  if (takesList(row.op)) {
    const choices: { value: Value; label: string }[] =
      field.type === "unit" || field.type === "branch" || field.type === "employee"
        ? places[field.type].map((o) => ({ value: o.id, label: o.name }))
        : field.type === "status"
          ? [{ value: "submitted", label: tv("submitted") }, { value: "late", label: tv("late") }]
          : (field.options ?? []);
    const values = Array.isArray(row.value) ? row.value : [];
    // each value keeps its own type behind the text the list works with
    const byText = new Map<string, Value>([...values, ...choices.map((c) => c.value)].map((v) => [String(v), v]));
    const options: PickOption[] = choices.map((c) => ({ value: String(c.value), label: c.label }));
    return (
      <MultiPick
        label={label}
        anyLabel={t("choose")}
        options={options}
        value={values.map(String)}
        onChange={(next) => onChange(next.map((text) => byText.get(text) ?? text))}
      />
    );
  }
  if (field.type === "boolean") {
    return (
      <select
        value={row.value === null ? "" : String(row.value)}
        onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "true")}
        aria-label={label}
        className={`${fieldClass} cursor-pointer`}
      >
        <option value="">{t("choose")}</option>
        <option value="true">{tv("yes")}</option>
        <option value="false">{tv("no")}</option>
      </select>
    );
  }
  if (field.type === "date") {
    return (
      <input
        type="date"
        min="1900-01-01"
        max="2999-12-31"
        value={typeof row.value === "string" ? row.value : ""}
        onChange={(e) => onChange(e.target.value || null)}
        aria-label={label}
        className={fieldClass}
      />
    );
  }
  if (field.type === "text") {
    return (
      <input
        value={typeof row.value === "string" ? row.value : ""}
        maxLength={200}
        onChange={(e) => onChange(e.target.value || null)}
        aria-label={label}
        className={fieldClass}
      />
    );
  }
  return <NumberInput value={typeof row.value === "number" ? row.value : null} onChange={onChange} label={label} />;
}

/** Holds the text being typed, for as long as it is the value it was given. */
function NumberInput({ value, onChange, label }: { value: number | null; onChange: (value: number | null) => void; label: string }) {
  const numberOf = (text: string) => (text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : null);
  const [text, setText] = useState(value === null ? "" : String(value));
  // another row's value, after one above it was removed
  const shown = numberOf(text) === value ? text : value === null ? "" : String(value);
  return (
    <input
      type="number"
      step="any"
      value={shown}
      onChange={(e) => {
        setText(e.target.value);
        onChange(numberOf(e.target.value));
      }}
      aria-label={label}
      className={fieldClass}
    />
  );
}
