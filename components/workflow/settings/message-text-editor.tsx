"use client";

import { useTranslations } from "next-intl";
import type { Rule } from "@/utils/rules/engine";
import { INPUT, SELECT, Setting, SettingGroup } from "./controls";
import { stepsBefore, triggerOf } from "./graph";
import { CustomRule } from "./mapped-fields";
import { compileText, parseText, type MessageText } from "./message-text";
import { FormNote } from "./rule-editor";
import { useSettings } from "./settings-context";
import { rowSources } from "./row-values";
import { useQuestionLabel, useSourceLabels, useStepNames } from "./texts";

/** A notification's title or body: a text, or one value put in as it is. */
export function MessageTextEditor({
  param, long, rule, onChange,
}: {
  param: "title" | "body";
  long?: boolean;
  rule: Rule | undefined;
  onChange: (rule: Rule | undefined) => void;
}) {
  const t = useTranslations("workflowSettings.message");
  const values = useValues();
  const text = parseText(rule);
  const anchor = `config.params.${param}`;
  const set = (next: MessageText) => onChange(compileText(next));

  return (
    <div className="flex flex-col gap-2">
      {text.kind === "custom" && (
        <SettingGroup anchor={anchor} label={t(param)}>
          <CustomRule rule={text.rule} />
        </SettingGroup>
      )}
      {text.kind !== "custom" && <Setting anchor={anchor} label={t(param)}>
        {(control) =>
          text.kind === "text" ? (
            long ? (
              <textarea {...control} dir="auto" rows={4} maxLength={2000} value={text.text} onChange={(e) => set({ kind: "text", text: e.target.value })} className={INPUT} />
            ) : (
              <input {...control} dir="auto" maxLength={200} value={text.text} onChange={(e) => set({ kind: "text", text: e.target.value })} className={INPUT} />
            )
          ) : (
            <select {...control} value={text.path} onChange={(e) => set({ kind: "value", path: e.target.value })} className={SELECT}>
              {!values.some((v) => v.path === text.path) && <option value={text.path} disabled>{t("notThere", { name: text.path })}</option>}
              {values.map((v) => (
                <option key={v.path} value={v.path}>{v.label}</option>
              ))}
            </select>
          )
        }
      </Setting>}
      <Setting anchor={`${anchor}.kind`} label={t("kind", { part: t(param) })}>
        {(control) => (
          <select
            {...control}
            value={text.kind}
            onChange={(e) => set(e.target.value === "value" ? { kind: "value", path: values[0].path } : { kind: "text", text: "" })}
            className={SELECT}
          >
            <option value="text">{t("kinds.text")}</option>
            <option value="value">{t("kinds.value")}</option>
            {text.kind === "custom" && <option value="custom" disabled>{t("kinds.custom")}</option>}
          </select>
        )}
      </Setting>
      {text.kind === "value" && <FormNote />}
    </div>
  );
}

/** What can be put into a message: only what reads as words or numbers, so
 * no unit or role ids. */
function useValues(): { path: string; label: string }[] {
  const t = useTranslations("workflowSettings.source");
  const tLogic = useTranslations("builder.logic");
  const { document, node, questions, hiddenFields, tables } = useSettings();
  const labelled = useSourceLabels();
  const stepNames = useStepNames()(document.nodes);
  const questionLabel = useQuestionLabel();
  const before = stepsBefore(document, node.id);
  return [
    ...Object.keys(triggerOf(document)?.config.fields ?? {}).map((name) => ({ path: `fields.${name}`, label: t("field", { name }) })),
    ...questions.map((q) => ({ path: `q.${q.key}`, label: questionLabel(q) })),
    ...hiddenFields.map((h) => ({ path: `hidden.${h.key}`, label: tLogic("hiddenField", { key: h.label?.trim() || h.key }) })),
    ...document.nodes
      .filter((n) => before.has(n.id) && (n.type === "approval" || n.type === "task"))
      .map((n) => ({ path: `decisions.${n.id}.comment`, label: t("comment", { step: stepNames[n.id] }) })),
    // a row's id and its links are numbers that say nothing
    ...labelled(rowSources(document, node, tables, { links: false }), document.nodes),
    { path: "submission.score", label: t("score") },
    { path: "unit.name", label: t("unitName") },
  ];
}
