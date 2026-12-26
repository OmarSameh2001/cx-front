"use client";

import { useState, type ReactNode } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { HiddenFieldDef } from "@/dto/form/form";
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
  type OtherSource,
  type ReadsPath,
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

/** For rules that aren't a form's own (a workflow's): what else they may
 * read. It takes the place of the form around the editor (LogicScope). */
export interface RuleScope {
  sources: OtherSource[];
  hiddenFields: HiddenFieldDef[];
  /** which paths can be edited here, also when their source is gone */
  reads: ReadsPath;
  /** the path a new condition starts on; none: the last question */
  start?: string;
  /** Picks a unit or a role: 0 is none yet. */
  pickId: (props: { kind: "unit" | "role"; value: number; onChange: (id: number) => void; disabled?: boolean }) => ReactNode;
}

interface Props {
  rule: Rule | null | undefined;
  onChange: (rule: Rule | null) => void;
  /** The questions the rule may read. */
  questions: FormField[];
  disabled?: boolean;
  scope?: RuleScope;
}

type SourceOption = { value: string; label: string; source: Source; field?: FormField; other?: OtherSource };

export default function ConditionEditor({ rule: given, onChange, questions, disabled, scope }: Props) {
  // a route without conditions yet holds `false`: nothing to show
  const rule = given === false ? null : given;
  const t = useTranslations("builder.logic");
  const form = useLogicScope();
  const { units, roles } = form;
  const hiddenFields = scope?.hiddenFields ?? form.hiddenFields;
  const [set, setSet] = useState<ConditionSet>(() => parseSet(rule, scope?.reads) ?? emptySet());
  // the rule this editor last wrote or was given; a change from outside
  // (a condition dropped before saving) starts it again from the new rule
  const [seen, setSeen] = useState<unknown>(rule ?? null);
  if (!equal(seen, rule ?? null)) {
    setSeen(rule ?? null);
    if (!equal(compileSet(set), rule ?? null)) setSet(parseSet(rule, scope?.reads) ?? emptySet());
  }

  const custom = rule != null && parseSet(rule, scope?.reads) == null;

  const commit = (next: ConditionSet) => {
    setSet(next);
    const compiled = compileSet(next);
    setSeen(compiled);
    onChange(compiled);
  };

  const sources: SourceOption[] = [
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
    ...(scope
      ? scope.sources.map((o) => ({
          value: `p:${o.path}`, label: o.label, source: { kind: "path" as const, path: o.path }, other: o,
        }))
      : [
          // a signed-in respondent's own unit and role; empty on a public link
          { value: "r:unit", label: t("respondentUnit"), source: { kind: "respondent" as const, name: "unit" as const } },
          { value: "r:role", label: t("respondentRole"), source: { kind: "respondent" as const, name: "role" as const } },
        ]),
  ];
  const choicesOf = (source: Source) =>
    source.kind === "respondent" ? (source.name === "unit" ? units : roles) : [];

  function questionLabel(f: FormField) {
    // a workflow's questions come in the order they are asked
    const number = scope ? questions.indexOf(f) + 1 : form.numberOf(f);
    return t("questionOption", { number, question: f.question.trim() || t("untitled") });
  }

  const fieldOf = (source: Source) =>
    source.kind === "q" ? questions.find((f) => f.key === source.key) : undefined;

  const newCondition = (): Condition | null => {
    if (!scope) return starterCondition(questions, hiddenFields, units.map((o) => o.id), true);
    const first = scope.sources.find((o) => o.path === scope.start);
    if (!first && questions.length + hiddenFields.length > 0) return starterCondition(questions, hiddenFields);
    const other = first ?? scope.sources[0];
    return other ? conditionFor({ kind: "path", path: other.path }, undefined, [], other) : null;
  };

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
              scope={scope}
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
  scope,
  disabled,
  onChange,
  onRemove,
}: {
  condition: Condition;
  sources: SourceOption[];
  choicesOf: (source: Source) => { id: number; name: string }[];
  field?: FormField;
  scope?: RuleScope;
  disabled?: boolean;
  onChange: (c: Condition) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("builder.logic");
  const { source } = condition;
  const sourceValue = valueOf(source);
  const found = sources.find((s) => s.value === sourceValue);
  const known = found != null;
  const other = found?.other;
  const row = source.kind === "q" ? source.row : undefined;
  const read = kindOf(source, field, other);
  // what a workflow reads may not be known (yet): a number stays one
  const kind = scope && read === "text" && holdsNumber(condition.value) ? "number" : read;
  const ops = opsFor(kind, field);
  const op = displayOp(condition, field);
  const options = other?.choices?.map((c) => c.value) ?? optionsOf(field, row);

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
        aria-label={scope ? t("source") : t("question")}
        value={known ? sourceValue : ""}
        disabled={disabled}
        onChange={(e) => {
          const picked = sources.find((s) => s.value === e.target.value);
          if (picked) onChange(conditionFor(picked.source, picked.field, choicesOf(picked.source).map((o) => o.id), picked.other));
        }}
        className={`${SELECT} sm:max-w-[16rem]`}
      >
        {!known && (
          <option value="">
            {source.kind === "path" ? t("unknownSource", { name: source.path }) : t("unknownQuestion")}
          </option>
        )}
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
            {opLabel(t, o, kind, source)}
          </option>
        ))}
      </select>
      {op !== "na" && (
        <ValueInput
          shape={valueShape(condition.op)}
          kind={kind}
          options={options}
          labels={other?.choices}
          ids={isIdKind(kind) ? choicesOf(source) : undefined}
          pickId={scope?.pickId}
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

const holdsNumber = (value: unknown) => typeof (Array.isArray(value) ? value[0] : value) === "number";

function valueOf(source: Source): string {
  if (source.kind === "q") return `q:${source.key}`;
  if (source.kind === "path") return `p:${source.path}`;
  return source.kind === "respondent" ? `r:${source.name}` : `h:${source.name}`;
}

function opLabel(t: Translate, op: Op, kind: ValueKind, source: Source): string {
  // nobody "answers" a score or a decision
  if (source.kind === "path" && (op === "answered" || op === "not_answered")) return t(`opValue.${op}`);
  if ((kind === "date" || kind === "time") && (op === "lt" || op === "gt")) return t(`opDate.${op}`);
  if (kind === "multi" && (op === "any_of" || op === "none_of")) return t(`opMulti.${op}`);
  return t(`op.${op}`);
}

function ValueInput({
  shape,
  kind,
  options,
  labels,
  ids,
  pickId,
  value,
  disabled,
  onChange,
}: {
  shape: ReturnType<typeof valueShape>;
  kind: ValueKind;
  options: string[];
  /** what to show for an option that isn't its own text */
  labels?: { value: string; label: string }[];
  ids?: { id: number; name: string }[];
  pickId?: RuleScope["pickId"];
  value: unknown;
  disabled?: boolean;
  onChange: (value: unknown) => void;
}) {
  const t = useTranslations("builder.logic");
  if (shape === "none") return null;
  const optionLabel = (o: string) => labels?.find((l) => l.value === o)?.label ?? (o === OTHER ? t("otherOption") : o);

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
            <span className="break-words">{options.includes(o) || o === OTHER ? optionLabel(o) : t("removedOption", { value: o })}</span>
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
    if (pickId && isIdKind(kind)) return pickId({ kind, value: current, onChange, disabled });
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
            {optionLabel(o)}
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
