"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CellInput } from "@/components/data-tables/cell-input";
import type { Column, ColumnType } from "@/dto/data-table/data-table";
import { isGridType, type FormField } from "@/dto/form/form-field";
import { valueKind } from "@/utils/form/conditions";
import { inputOf, valueOf } from "@/utils/data-tables/data-tables";
import type { Rule } from "@/utils/rules/engine";
import { SELECT, Setting, type ControlProps } from "./controls";
import { parseMapping } from "./field-mapping";
import { stepsBefore, triggerOf } from "./graph";
import { CustomRule, FixedValue } from "./mapped-fields";
import { rowSources, rowValues } from "./row-values";
import { useSettings } from "./settings-context";
import { mappedKind, questionsOf } from "./sources";
import { useQuestionLabel, useSourceLabels, useStepNames } from "./texts";

// What goes into a column of a table, into the match of a row or into an input
// of another workflow: an answer, a mapped field, a value of an earlier table
// step's row, or a fixed value.

const GROUPS = ["answers", "fields", "rows"] as const;

export interface ValueOption {
  path: string;
  label: string;
  group: (typeof GROUPS)[number];
  /** what column it fits, as checks.py sees it; null: it can't be told */
  type: ColumnType | "list" | null;
  /** of a link or a row's id: whose rows it names */
  table?: number;
}

function answerType(q: FormField, row?: number): ValueOption["type"] {
  switch (valueKind(q, row)) {
    case "number":
      return "number";
    case "boolean":
    case "file":
      return "boolean";
    case "date":
      return q.config?.include_year !== false && !q.config?.include_time ? "date" : "text";
    case "multi":
      return "list";
    case null:
      return null;
    default:
      return "text";
  }
}

function fieldType(rule: Rule, questions: FormField[]): ValueOption["type"] {
  if (parseMapping(rule).kind === "custom") return null;
  const { kind } = mappedKind(rule, questions);
  if (kind === "number" || kind === "unit" || kind === "role") return "number";
  if (kind === "boolean" || kind === "file") return "boolean";
  if (kind === "date") return "date";
  return kind === "multi" ? "list" : "text";
}

export function useValueOptions(): ValueOption[] {
  const t = useTranslations("workflowSettings.source");
  const tLogic = useTranslations("builder.logic");
  const { document, node, questions, hiddenFields, stepForms, tables } = useSettings();
  const stepNames = useStepNames()(document.nodes);
  const questionLabel = useQuestionLabel();
  const labelled = useSourceLabels();
  const before = stepsBefore(document, node.id);

  /** An answer, or each row of a grid. */
  const asked = (q: FormField, path: string, label: (row?: string) => string): ValueOption[] =>
    (isGridType(q.type) ? (q.config?.rows ?? []) : [undefined]).map((row, i) => ({
      path: row === undefined ? path : `${path}.${i}`,
      label: label(row),
      group: "answers",
      type: answerType(q, row === undefined ? undefined : i),
    }));

  const rows = labelled(rowSources(document, node, tables), document.nodes);
  return [
    ...questions.flatMap((q) =>
      asked(q, `q.${q.key}`, (row) => (row === undefined ? questionLabel(q) : `${questionLabel(q)} – ${row}`)),
    ),
    ...hiddenFields.map((h): ValueOption => ({
      path: `hidden.${h.key}`, label: tLogic("hiddenField", { key: h.label?.trim() || h.key }), group: "answers", type: "text",
    })),
    ...document.nodes.flatMap((n) => {
      const form = before.has(n.id) && n.type === "form" && n.config.form_id !== null ? stepForms[n.config.form_id] : null;
      return questionsOf(form ?? null).flatMap((q) =>
        asked(q, `forms.${n.id}.${q.key}`, (row) =>
          t(row === undefined ? "answer" : "answerRow", {
            step: stepNames[n.id], question: q.question.trim() || tLogic("untitled"), row: row ?? "",
          }),
        ),
      );
    }),
    ...Object.entries(triggerOf(document)?.config.fields ?? {}).map(([name, rule]): ValueOption => ({
      path: `fields.${name}`, label: t("field", { name }), group: "fields", type: fieldType(rule, questions),
    })),
    ...rowValues(document, node, tables).map((v, i): ValueOption => ({
      path: v.path, label: rows[i].label, group: "rows", type: v.type, table: v.table,
    })),
  ];
}

/** Whether checks.py may let it into this column: a link takes only ids of its own table. */
export function fitsColumn(option: ValueOption, column: Column): boolean {
  if (column.type === "text") return true;
  if (column.type === "link") return option.type === null || (option.type === "link" && option.table === column.table_id);
  if (column.type === "number" && option.type === "link") return true;
  return option.type === null || option.type === column.type;
}

const pathOf = (rule: Rule): string | null =>
  typeof rule === "object" && rule !== null && !Array.isArray(rule) && Object.keys(rule).length === 1 && typeof rule.var === "string"
    ? rule.var
    : null;

export function ValueSetting({
  anchor, label, hint, rule, options, column, optional, canEmpty, onChange,
}: {
  anchor: string;
  label: string;
  hint?: string;
  /** undefined: left out; null: nothing chosen yet */
  rule: Rule | undefined;
  options: ValueOption[];
  /** of a table; without one a fixed value says its own kind */
  column?: Column;
  /** may be left out */
  optional?: string;
  /** "" empties the column */
  canEmpty?: boolean;
  onChange: (rule: Rule | undefined) => void;
}) {
  const t = useTranslations("workflowSettings.value");
  // a fixed value being typed is still none: the input must stay
  const [fixing, setFixing] = useState(false);
  const path = rule === undefined ? null : pathOf(rule);
  const mode =
    rule === undefined ? "absent"
    : rule === null ? (fixing ? "fixed" : "none")
    : typeof rule !== "object" ? (rule === "" && canEmpty ? "empty" : "fixed")
    : path !== null ? `var:${path}` : "custom";
  const offered = options.filter((o) => !column || fitsColumn(o, column) || o.path === path);

  const choose = (next: string) => {
    setFixing(next === "fixed");
    if (next === "absent") onChange(undefined);
    else if (next === "empty") onChange("");
    else if (next === "fixed") onChange(column ? null : "");
    else if (next.startsWith("var:")) onChange({ var: next.slice(4) });
    else onChange(null);
  };

  return (
    <Setting anchor={anchor} label={label} hint={hint}>
      {(control) => (
        <div className="flex min-w-0 flex-col gap-2">
          <select {...control} value={mode} onChange={(e) => choose(e.target.value)} className={SELECT}>
            {optional !== undefined && <option value="absent">{optional}</option>}
            {(mode === "none" || optional === undefined) && <option value="none">{t("choose")}</option>}
            <option value="fixed">{t("fixed")}</option>
            {canEmpty && <option value="empty">{t("empty")}</option>}
            {path !== null && !offered.some((o) => o.path === path) && (
              <option value={mode} disabled>{t("notThere", { name: path })}</option>
            )}
            {GROUPS.map((group) => {
              const found = offered.filter((o) => o.group === group);
              return found.length === 0 ? null : (
                <optgroup key={group} label={t(`groups.${group}`)}>
                  {found.map((o) => (
                    <option key={o.path} value={`var:${o.path}`}>{o.label}</option>
                  ))}
                </optgroup>
              );
            })}
            {mode === "custom" && <option value="custom" disabled>{t("custom")}</option>}
          </select>
          {mode === "custom" && <CustomRule rule={rule as Rule} />}
          {mode === "fixed" && column && <FixedCell control={control} label={label} column={column} rule={rule ?? null} onChange={(next) => { setFixing(true); onChange(next); }} />}
          {mode === "fixed" && !column && (
            <FixedValue anchor={anchor} value={(rule ?? "") as string | number | boolean} onChange={onChange} />
          )}
        </div>
      )}
    </Setting>
  );
}

/** A fixed value in the input the column's type takes. */
function FixedCell({
  control, label, column, rule, onChange,
}: {
  control: ControlProps;
  label: string;
  column: Column;
  rule: Rule;
  onChange: (rule: Rule) => void;
}) {
  const t = useTranslations("workflowSettings.value");
  const { tables, readOnly } = useSettings();
  const stored = rule === null || typeof rule === "object" ? undefined : rule;
  // what is typed, which may not be a value yet
  const [draft, setDraft] = useState(() => inputOf(column.type, stored));
  const [seen, setSeen] = useState(rule);
  const [linkText, setLinkText] = useState<string | null>(null);
  if (seen !== rule) {
    setSeen(rule);
    if ((valueOf(column.type, draft) ?? null) !== rule) setDraft(inputOf(column.type, stored));
  }
  const invalid = valueOf(column.type, draft) === undefined;
  const id = `${control.id}-fixed`;
  const name = t("fixedFor", { name: label });
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">{name}</label>
      <CellInput
        column={column}
        id={id}
        label={name}
        value={draft}
        onChange={(text) => {
          setDraft(text);
          // none while it isn't a value: the one before must not be what runs
          onChange(valueOf(column.type, text) ?? null);
        }}
        target={column.table_id ? tables[column.table_id] : undefined}
        linkText={linkText}
        onLinkText={setLinkText}
        disabled={readOnly}
        invalid={invalid}
        single
      />
      {invalid && <p className="text-xs text-destructive">{t("invalid")}</p>}
    </div>
  );
}
