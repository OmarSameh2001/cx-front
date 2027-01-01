"use client";

import { useState } from "react";
import { CalendarRange, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { isGridType, type FormField } from "@/dto/form/form-field";
import type { RuleFields } from "@/dto/workflow/document";
import type { Rule } from "@/utils/rules/engine";
import { plainDigits } from "@/utils/form/digits";
import { CARD, INPUT, REMOVE_BUTTON, SELECT, SMALL_BUTTON, SettingGroup, Setting, useNumberDraft } from "./controls";
import {
  changeField, cleanName, compileMapping, freeName, MAX_FIELDS, nameProblem, parseMapping, type Mapping, type MappingKind,
} from "./field-mapping";
import { fieldsReadBy } from "./paths";
import { FormNote } from "./rule-editor";
import { useSettings } from "./settings-context";
import { dateQuestions } from "./sources";
import { useQuestionLabel, useStepNames } from "./texts";

const AT = "config.fields";
const NAME_BASE = "field";
const DAYS_NAME = "working_days";

/** What the trigger works out when it fires, under names later steps read. */
export function MappedFields({ value, onChange }: { value: RuleFields; onChange: (next: RuleFields) => void }) {
  const t = useTranslations("workflowSettings.fields");
  const { document, node, questions, hiddenFields, readOnly } = useSettings();
  const stepNames = useStepNames()(document.nodes);
  const names = Object.keys(value);
  const dates = dateQuestions(questions);
  const others = document.nodes.filter((n) => n.id !== node.id).map((n) => ({ step: stepNames[n.id], reads: fieldsReadBy(n) }));
  // a workflow another one starts gets fields nobody can list here
  const gone = node.type === "trigger" && node.config.events.length > 0
    ? [...new Set(others.flatMap((o) => [...o.reads]))].filter((name) => !Object.hasOwn(value, name))
    : [];

  const add = (base: string, mapping: Mapping) => onChange({ ...value, [freeName(value, base)]: compileMapping(mapping) });

  return (
    <SettingGroup anchor={AT} label={t("title")} hint={t("hint")}>
      {names.length > 0 && <FormNote />}
      {gone.length > 0 && (
        <ul role="status" className="flex flex-col gap-1 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
          {gone.map((name) => (
            <li key={name}>
              {t("gone", { name, steps: others.filter((o) => o.reads.has(name)).map((o) => o.step).join(t("comma")) })}
            </li>
          ))}
        </ul>
      )}
      {names.map((name, i) => (
        // by position: a name being typed must keep its input
        <FieldCard
          key={i}
          name={name}
          rule={value[name]}
          others={names.filter((n) => n !== name)}
          usedBy={others.filter((o) => o.reads.has(name)).map((o) => o.step)}
          onChange={(next) => onChange(changeField(value, name, next))}
        />
      ))}
      {!readOnly && (names.length < MAX_FIELDS ? (
        <div className="flex flex-col gap-1">
          {dates.length > 1 && (
            <button
              type="button"
              onClick={() => add(DAYS_NAME, { kind: "working_days", from: dates[0].key, to: dates[1].key })}
              className={SMALL_BUTTON}
            >
              <CalendarRange className="h-3.5 w-3.5" />
              {t("addWorkingDays")}
            </button>
          )}
          <button type="button" onClick={() => add(NAME_BASE, starting("question", questions, hiddenFields))} className={SMALL_BUTTON}>
            <Plus className="h-3.5 w-3.5" />
            {t("add")}
          </button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("max", { max: MAX_FIELDS })}</p>
      ))}
    </SettingGroup>
  );
}

function questionMapping(question: FormField): Mapping {
  return { kind: "question", key: question.key, ...(isGridType(question.type) ? { row: 0 } : {}) };
}

/** What a field starts with when its kind is chosen. */
function starting(kind: MappingKind, questions: FormField[], hiddenFields: { key: string }[]): Mapping {
  const dates = dateQuestions(questions);
  switch (kind) {
    case "question":
      return questions[0] ? questionMapping(questions[0]) : { kind: "none" };
    case "hidden":
      return hiddenFields[0] ? { kind, name: hiddenFields[0].key } : { kind: "none" };
    case "working_days":
    case "days":
      return { kind, from: dates[0]?.key ?? null, to: dates[1]?.key ?? null };
    case "fixed":
      return { kind, value: "" };
    default:
      return kind === "score" ? { kind } : { kind: "none" };
  }
}

function FieldCard({
  name, rule, others, usedBy, onChange,
}: {
  name: string;
  rule: Rule;
  others: string[];
  usedBy: string[];
  onChange: (next: { name: string; rule: Rule } | null) => void;
}) {
  const t = useTranslations("workflowSettings.fields");
  const { questions, hiddenFields, readOnly } = useSettings();
  const mapping = parseMapping(rule);
  const anchor = `${AT}.${name}`;
  const set = (next: Mapping) => onChange({ name, rule: compileMapping(next) });

  // a name the API would refuse, or that is taken, stays here until it is fixed
  const [draft, setDraft] = useState(name);
  const [seen, setSeen] = useState(name);
  if (seen !== name) {
    setSeen(name);
    setDraft(name);
  }
  const problem = nameProblem(draft, others);

  const kinds: Exclude<MappingKind, "none">[] = [
    "question",
    ...(hiddenFields.length > 0 || mapping.kind === "hidden" ? (["hidden"] as const) : []),
    "working_days", "days", "score", "fixed",
    ...(mapping.kind === "custom" ? (["custom"] as const) : []),
  ];

  return (
    <div className={CARD}>
      <Setting
        anchor={anchor}
        label={t("name")}
        problem={problem && t(`nameProblem.${problem}`)}
        hint={usedBy.length > 0 ? t("usedBy", { steps: usedBy.join(t("comma")) }) : t("nameHint")}
      >
        {(control) => (
          <div className="flex items-center gap-1">
            <input
              {...control}
              dir="ltr"
              value={draft}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                const next = cleanName(plainDigits(e.target.value));
                setDraft(next);
                if (next !== name && nameProblem(next, others) === null) onChange({ name: next, rule });
              }}
              className={INPUT}
            />
            {!readOnly && (
              <button type="button" onClick={() => onChange(null)} aria-label={t("remove", { name })} title={t("remove", { name })} className={REMOVE_BUTTON}>
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </Setting>
      <Setting anchor={`${anchor}.kind`} label={t("value")}>
        {(control) => (
          <select
            {...control}
            value={mapping.kind === "none" ? "" : mapping.kind}
            onChange={(e) => set(starting(e.target.value as MappingKind, questions, hiddenFields))}
            className={SELECT}
          >
            {mapping.kind === "none" && <option value="" disabled>{t("choose")}</option>}
            {kinds.map((kind) => (
              <option key={kind} value={kind} disabled={kind === "custom"}>{t(`kind.${kind}`)}</option>
            ))}
          </select>
        )}
      </Setting>
      <MappingValue anchor={anchor} mapping={mapping} onChange={set} />
      {mapping.kind === "none" && <p className="text-xs text-destructive">{t("empty")}</p>}
    </div>
  );
}

function MappingValue({ anchor, mapping, onChange }: { anchor: string; mapping: Mapping; onChange: (next: Mapping) => void }) {
  const t = useTranslations("workflowSettings.fields");
  const { questions, hiddenFields } = useSettings();

  if (mapping.kind === "question") {
    const question = questions.find((q) => q.key === mapping.key);
    const rows = question?.type === "ranking"
      ? (question.options ?? []).map((_, i) => t("place", { number: i + 1 }))
      : (question?.config?.rows ?? []);
    return (
      <>
        <QuestionSetting
          anchor={`${anchor}.question`}
          label={t("question")}
          value={mapping.key}
          questions={questions}
          onChange={(key) => {
            const next = questions.find((q) => q.key === key);
            if (next) onChange(questionMapping(next));
          }}
        />
        {mapping.row !== undefined && (
          <Setting anchor={`${anchor}.row`} label={t("row")}>
            {(control) => (
              <select {...control} value={mapping.row} onChange={(e) => onChange({ ...mapping, row: Number(e.target.value) })} className={SELECT}>
                {mapping.row! >= rows.length && <option value={mapping.row}>{t("rowGone", { number: mapping.row! + 1 })}</option>}
                {rows.map((row, i) => (
                  <option key={i} value={i}>{row}</option>
                ))}
              </select>
            )}
          </Setting>
        )}
      </>
    );
  }
  if (mapping.kind === "hidden") {
    return (
      <Setting anchor={`${anchor}.hidden`} label={t("hidden")}>
        {(control) => (
          <select {...control} value={mapping.name} onChange={(e) => onChange({ kind: "hidden", name: e.target.value })} className={SELECT}>
            {!hiddenFields.some((h) => h.key === mapping.name) && <option value={mapping.name}>{t("notThere", { name: mapping.name })}</option>}
            {hiddenFields.map((h) => (
              <option key={h.key} value={h.key}>{h.label?.trim() || h.key}</option>
            ))}
          </select>
        )}
      </Setting>
    );
  }
  if (mapping.kind === "working_days" || mapping.kind === "days") {
    const dates = dateQuestions(questions);
    return (
      <>
        {(["from", "to"] as const).map((end) => (
          <QuestionSetting
            key={end}
            anchor={`${anchor}.${end}`}
            label={t(end)}
            value={mapping[end]}
            questions={dates}
            problem={mapping[end] === null ? t("dateMissing") : null}
            onChange={(key) => onChange({ ...mapping, [end]: key })}
          />
        ))}
        <p className="text-xs text-muted-foreground">{t(`explain.${mapping.kind}`)}</p>
      </>
    );
  }
  if (mapping.kind === "fixed") return <FixedValue anchor={anchor} value={mapping.value} onChange={(value) => onChange({ kind: "fixed", value })} />;
  if (mapping.kind === "custom") return <CustomRule rule={mapping.rule} />;
  return null;
}

/** A rule this panel can't show in its own words. */
export function CustomRule({ rule }: { rule: Rule }) {
  const t = useTranslations("workflowSettings");
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{t("customRule")}</p>
      <code dir="ltr" className="block max-h-32 overflow-auto break-all rounded bg-background p-2 text-xs text-foreground">
        {JSON.stringify(rule)}
      </code>
    </div>
  );
}

function QuestionSetting({
  anchor, label, value, questions, problem, onChange,
}: {
  anchor: string;
  label: string;
  value: string | null;
  questions: FormField[];
  problem?: string | null;
  onChange: (key: string) => void;
}) {
  const t = useTranslations("workflowSettings.fields");
  const questionLabel = useQuestionLabel();
  const known = questions.some((q) => q.key === value);
  return (
    <Setting anchor={anchor} label={label} problem={problem}>
      {(control) => (
        <select {...control} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className={SELECT}>
          {!known && <option value={value ?? ""} disabled>{value === null ? t("choose") : t("notThere", { name: value })}</option>}
          {questions.map((q) => (
            <option key={q.key} value={q.key}>{questionLabel(q)}</option>
          ))}
        </select>
      )}
    </Setting>
  );
}

type FixedType = "text" | "number" | "boolean";

export function FixedValue({
  anchor, value, onChange,
}: {
  anchor: string;
  value: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const t = useTranslations("workflowSettings.fields");
  const type: FixedType = typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "text";
  const start: Record<FixedType, string | number | boolean> = { text: "", number: 0, boolean: true };
  return (
    <>
      <Setting anchor={`${anchor}.type`} label={t("fixedType")}>
        {(control) => (
          <select {...control} value={type} onChange={(e) => onChange(start[e.target.value as FixedType])} className={SELECT}>
            {(["text", "number", "boolean"] as const).map((o) => (
              <option key={o} value={o}>{t(`fixedTypes.${o}`)}</option>
            ))}
          </select>
        )}
      </Setting>
      {typeof value === "number" ? (
        <FixedNumber anchor={`${anchor}.fixed`} value={value} onChange={onChange} />
      ) : (
        <Setting anchor={`${anchor}.fixed`} label={t("fixed")}>
          {(control) =>
            typeof value === "boolean" ? (
              <select {...control} value={String(value)} onChange={(e) => onChange(e.target.value === "true")} className={SELECT}>
                <option value="true">{t("yes")}</option>
                <option value="false">{t("no")}</option>
              </select>
            ) : (
              <input {...control} dir="auto" value={value} maxLength={2000} onChange={(e) => onChange(e.target.value)} className={INPUT} />
            )
          }
        </Setting>
      )}
    </>
  );
}

function FixedNumber({ anchor, value, onChange }: { anchor: string; value: number; onChange: (value: number) => void }) {
  const t = useTranslations("workflowSettings.fields");
  const { invalid, input } = useNumberDraft(value, () => true, onChange);
  return (
    <Setting anchor={anchor} label={t("fixed")} problem={invalid ? t("numberInvalid") : null}>
      {(control) => <input {...control} {...input} step="any" className={INPUT} />}
    </Setting>
  );
}
