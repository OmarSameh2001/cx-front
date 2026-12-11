"use client";

import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { FormField } from "@/dto/form/form-field";
import { equal, type Rule } from "@/utils/rules/engine";
import {
  compileSet,
  conditionFor,
  starterCondition,
  defaultValue,
  kindOf,
  optionsOf,
  displayOp,
  emptySet,
  isIdKind,
  opsFor,
  parseSet,
  valueShape,
  type Condition,
  type ConditionSet,
  type Join,
  type Op,
  type Source,
  type ValueKind,
} from "@/utils/form/conditions";
import { NOT_APPLICABLE, OTHER } from "@/utils/form/logic";
import { useLogicScope } from "./logic-context";

// The condition builder (T2.3.3): groups of conditions joined by AND / OR.
// It edits rules it wrote itself; any other rule shows as a custom one,
// kept as it is unless replaced.

const SELECT =
  "min-w-0 px-2 py-1.5 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary hover:bg-accent disabled:opacity-60 disabled:cursor-not-allowed";
const INPUT =
  "min-w-0 px-2 py-1.5 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary disabled:opacity-60";
const SMALL_BUTTON =
  "inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed";
const ICON_BUTTON =
  "p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed";

interface Props {
  rule: Rule | null | undefined;
  onChange: (rule: Rule | null) => void;
  /** The questions the rule may read. */
  questions: FormField[];
  disabled?: boolean;
}

export default function ConditionEditor({ rule: given, onChange, questions, disabled }: Props) {
  // a route without conditions yet holds `false`: nothing to show
  const rule = given === false ? null : given;
  const t = useTranslations("builder.logic");
  const { hiddenFields, numberOf, units, roles } = useLogicScope();
  const [set, setSet] = useState<ConditionSet>(() => parseSet(rule) ?? emptySet());
  // the rule this editor last wrote or was given; a change from outside
  // (a condition dropped before saving) starts it again from the new rule
  const [seen, setSeen] = useState<unknown>(rule ?? null);
  if (!equal(seen, rule ?? null)) {
    setSeen(rule ?? null);
    if (!equal(compileSet(set), rule ?? null)) setSet(parseSet(rule) ?? emptySet());
  }

  const custom = rule != null && parseSet(rule) == null;

  const commit = (next: ConditionSet) => {
    setSet(next);
    const compiled = compileSet(next);
    setSeen(compiled);
    onChange(compiled);
  };

  const sources: { value: string; label: string; source: Source; field?: FormField }[] = [
    ...questions.map((f) => ({
      value: `q:${f.key}`,
      label: questionLabel(f),
      source: { kind: "q" as const, key: f.key },
      field: f,
    })),
    ...hiddenFields.map((h) => ({
      value: `h:${h.key}`,
      label: t("hiddenField", { key: h.label?.trim() || h.key }),
      source: { kind: "hidden" as const, name: h.key },
    })),
    // a signed-in respondent's own unit and role; empty on a public link
    { value: "r:unit", label: t("respondentUnit"), source: { kind: "respondent" as const, name: "unit" as const } },
    { value: "r:role", label: t("respondentRole"), source: { kind: "respondent" as const, name: "role" as const } },
  ];
  const choicesOf = (source: Source) =>
    source.kind === "respondent" ? (source.name === "unit" ? units : roles) : [];

  function questionLabel(f: FormField) {
    return t("questionOption", { number: numberOf(f), question: f.question.trim() || t("untitled") });
  }

  const fieldOf = (source: Source) =>
    source.kind === "q" ? questions.find((f) => f.key === source.key) : undefined;

  const newCondition = (): Condition | null =>
    starterCondition(questions, hiddenFields, units.map((o) => o.id), true);

  if (custom) {
    return (
      <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-3">
        <p className="text-xs text-muted-foreground">{t("custom")}</p>
        <code dir="ltr" className="block max-h-32 overflow-auto rounded bg-background p-2 text-xs text-foreground break-all">
          {JSON.stringify(rule)}
        </code>
        {!disabled && (
          <button
            type="button"
            onClick={() => commit(emptySet())}
            className={`${SMALL_BUTTON} self-start`}
          >
            {t("customReplace")}
          </button>
        )}
      </div>
    );
  }

  if (sources.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("nothingToRead")}</p>;
  }

  const setGroup = (index: number, group: ConditionSet["groups"][number]) =>
    commit({ ...set, groups: set.groups.map((g, i) => (i === index ? group : g)) });

  return (
    <div className="flex flex-col gap-2">
      {set.groups.length > 1 && (
        <JoinPicker
          label={t("matchGroups")}
          value={set.join}
          disabled={disabled}
          onChange={(join) => commit({ ...set, join })}
        />
      )}
      {set.groups.map((group, gi) => (
        <div key={gi} className="flex flex-col gap-2 rounded-md border border-border p-2 sm:p-3">
          {set.groups.length > 1 && gi > 0 && (
            <span className="text-xs font-medium text-muted-foreground uppercase">
              {set.join === "and" ? t("and") : t("or")}
            </span>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {group.conditions.length > 1 ? (
              <JoinPicker
                label={t("matchConditions")}
                value={group.join}
                disabled={disabled}
                onChange={(join) => setGroup(gi, { ...group, join })}
              />
            ) : (
              <span />
            )}
            {set.groups.length > 1 && !disabled && (
              <button
                type="button"
                onClick={() => commit({ ...set, groups: set.groups.filter((_, i) => i !== gi) })}
                className={SMALL_BUTTON}
              >
                <X className="h-3.5 w-3.5" />
                {t("removeGroup")}
              </button>
            )}
          </div>
          {group.conditions.map((c, ci) => (
            <ConditionRow
              key={ci}
              condition={c}
              sources={sources}
              choicesOf={choicesOf}
              field={fieldOf(c.source)}
              disabled={disabled}
              onChange={(next) =>
                setGroup(gi, { ...group, conditions: group.conditions.map((x, i) => (i === ci ? next : x)) })
              }
              onRemove={() =>
                setGroup(gi, { ...group, conditions: group.conditions.filter((_, i) => i !== ci) })
              }
            />
          ))}
          {!disabled && (
            <button
              type="button"
              onClick={() => {
                const c = newCondition();
                if (c) setGroup(gi, { ...group, conditions: [...group.conditions, c] });
              }}
              className={`${SMALL_BUTTON} self-start`}
            >
              <Plus className="h-3.5 w-3.5" />
              {t("addCondition")}
            </button>
          )}
        </div>
      ))}
      {!disabled && set.groups.some((g) => g.conditions.length > 0) && (
        <button
          type="button"
          onClick={() => {
            const c = newCondition();
            commit({ ...set, groups: [...set.groups, { join: "and", conditions: c ? [c] : [] }] });
          }}
          className={`${SMALL_BUTTON} self-start`}
        >
          <Plus className="h-3.5 w-3.5" />
          {t("addGroup")}
        </button>
      )}
    </div>
  );
}

function JoinPicker({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: Join;
  disabled?: boolean;
  onChange: (join: Join) => void;
}) {
  const t = useTranslations("builder.logic");
  return (
    <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as Join)}
        className={SELECT}
      >
        <option value="and">{t("all")}</option>
        <option value="or">{t("any")}</option>
      </select>
    </label>
  );
}

function rowsOf(field?: FormField): string[] {
  return field?.config?.rows ?? [];
}

function ConditionRow({
  condition,
  sources,
  choicesOf,
  field,
  disabled,
  onChange,
  onRemove,
}: {
  condition: Condition;
  sources: { value: string; label: string; source: Source; field?: FormField }[];
  choicesOf: (source: Source) => { id: number; name: string }[];
  field?: FormField;
  disabled?: boolean;
  onChange: (c: Condition) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("builder.logic");
  const { source } = condition;
  const sourceValue =
    source.kind === "q" ? `q:${source.key}` : source.kind === "respondent" ? `r:${source.name}` : `h:${source.name}`;
  const known = sources.some((s) => s.value === sourceValue);
  const row = source.kind === "q" ? source.row : undefined;
  const kind = kindOf(source, field);
  const ops = opsFor(kind, field);
  const op = displayOp(condition, field);
  const options = optionsOf(field, row);

  const setOp = (next: Op) => {
    const value =
      next === "na"
        ? NOT_APPLICABLE
        : isIdKind(kind)
          ? typeof condition.value === "number" ? condition.value : (choicesOf(source)[0]?.id ?? 0)
          : defaultValue(next, kind, options);
    onChange({ source, op: next === "na" ? "eq" : next, value: next === "na" ? value : value });
  };

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start">
      <select
        aria-label={t("question")}
        value={known ? sourceValue : ""}
        disabled={disabled}
        onChange={(e) => {
          const picked = sources.find((s) => s.value === e.target.value);
          if (picked) onChange(conditionFor(picked.source, picked.field, choicesOf(picked.source).map((o) => o.id)));
        }}
        className={`${SELECT} sm:max-w-[16rem]`}
      >
        {!known && <option value="">{t("unknownQuestion")}</option>}
        {sources.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      {row != null && (
        <select
          aria-label={t("row")}
          value={row}
          disabled={disabled}
          onChange={(e) =>
            onChange(conditionFor({ kind: "q", key: (source as { key: string }).key, row: Number(e.target.value) }, field))
          }
          className={`${SELECT} sm:max-w-[12rem]`}
        >
          {rowsOf(field).map((r, i) => (
            <option key={i} value={i}>
              {r}
            </option>
          ))}
        </select>
      )}
      <select
        aria-label={t("operator")}
        value={op}
        disabled={disabled}
        onChange={(e) => setOp(e.target.value as Op)}
        className={SELECT}
      >
        {(ops.includes(op) ? ops : [op, ...ops]).map((o) => (
          <option key={o} value={o}>
            {opLabel(t, o, kind)}
          </option>
        ))}
      </select>
      {op !== "na" && (
        <ValueInput
          shape={valueShape(condition.op)}
          kind={kind}
          options={options}
          ids={isIdKind(kind) ? choicesOf(source) : undefined}
          value={condition.value}
          disabled={disabled}
          onChange={(value) => onChange({ ...condition, value })}
        />
      )}
      {!disabled && (
        <button type="button" onClick={onRemove} aria-label={t("removeCondition")} className={`${ICON_BUTTON} self-start`}>
          <Trash2 className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

type Translate = ReturnType<typeof useTranslations<"builder.logic">>;

function opLabel(t: Translate, op: Op, kind: ValueKind): string {
  if ((kind === "date" || kind === "time") && (op === "lt" || op === "gt")) return t(`opDate.${op}`);
  if (kind === "multi" && (op === "any_of" || op === "none_of")) return t(`opMulti.${op}`);
  return t(`op.${op}`);
}

function ValueInput({
  shape,
  kind,
  options,
  ids,
  value,
  disabled,
  onChange,
}: {
  shape: ReturnType<typeof valueShape>;
  kind: ValueKind;
  options: string[];
  ids?: { id: number; name: string }[];
  value: unknown;
  disabled?: boolean;
  onChange: (value: unknown) => void;
}) {
  const t = useTranslations("builder.logic");
  if (shape === "none") return null;

  if (shape === "list") {
    const chosen = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
    // an option renamed or removed since: still listed, so it can be unticked
    const all = [...options, ...chosen.filter((c) => !options.includes(c))];
    if (all.length === 0) return <span className="text-xs text-muted-foreground self-center">{t("noOptions")}</span>;
    return (
      <div className="flex flex-wrap gap-x-3 gap-y-1 self-center">
        {all.map((o) => (
          <label key={o} className="inline-flex items-center gap-1.5 text-sm text-foreground">
            <input
              type="checkbox"
              checked={chosen.includes(o)}
              disabled={disabled}
              onChange={(e) => onChange(e.target.checked ? [...chosen, o] : chosen.filter((c) => c !== o))}
              className="accent-primary"
            />
            <span className="break-words">{o === OTHER ? t("otherOption") : options.includes(o) ? o : t("removedOption", { value: o })}</span>
          </label>
        ))}
      </div>
    );
  }

  const inputType = kind === "number" ? "number" : kind === "date" ? "date" : kind === "time" ? "time" : "text";
  const parse = (raw: string): unknown => (kind === "number" ? (raw === "" ? null : Number(raw)) : raw);
  const show = (v: unknown) => (v == null ? "" : String(v));

  if (shape === "range") {
    const [low, high] = Array.isArray(value) ? value : [null, null];
    return (
      <div className="flex items-center gap-2">
        <input
          type={inputType}
          aria-label={t("from")}
          value={show(low)}
          disabled={disabled}
          onChange={(e) => onChange([parse(e.target.value), high])}
          className={`${INPUT} w-28`}
        />
        <span className="text-xs text-muted-foreground">{t("and")}</span>
        <input
          type={inputType}
          aria-label={t("to")}
          value={show(high)}
          disabled={disabled}
          onChange={(e) => onChange([low, parse(e.target.value)])}
          className={`${INPUT} w-28`}
        />
      </div>
    );
  }

  if (ids) {
    // a unit or role: its id is the value; one since removed stays listed
    const current = typeof value === "number" ? value : 0;
    return (
      <select
        aria-label={t("value")}
        value={current}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`${SELECT} sm:max-w-[14rem]`}
      >
        {!ids.some((o) => o.id === current) && (
          <option value={current}>{current ? t("removedOption", { value: String(current) }) : t("pickValue")}</option>
        )}
        {ids.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    );
  }

  if (kind === "choice") {
    const current = typeof value === "string" ? value : "";
    return (
      <select
        aria-label={t("value")}
        value={current}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`${SELECT} sm:max-w-[14rem]`}
      >
        {!options.includes(current) && (
          <option value={current}>{current ? t("removedOption", { value: current }) : t("pickValue")}</option>
        )}
        {options.map((o) => (
          <option key={o} value={o}>
            {o === OTHER ? t("otherOption") : o}
          </option>
        ))}
      </select>
    );
  }

  return (
    <input
      type={inputType}
      aria-label={t("value")}
      value={show(value)}
      disabled={disabled}
      onChange={(e) => onChange(parse(e.target.value))}
      className={`${INPUT} ${kind === "number" ? "w-28" : "sm:w-56"}`}
    />
  );
}
