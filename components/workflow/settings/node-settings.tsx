"use client";

import { useEffect, useId, useMemo, useRef } from "react";
import { useTranslations } from "next-intl";
import type { RuleScope } from "@/components/form/logic/condition-editor";
import {
  ACTIONS, defaultConfig, TRIGGER_EVENTS, type ApprovalMode, type EndOutcome, type NodeConfigs, type NodeOf, type NodeType, type ReviewStatus,
} from "@/dto/workflow/document";
import type { WorkflowReferences } from "@/dto/workflow/workflow";
import type { Rule } from "@/utils/rules/engine";
import { BranchesEditor } from "./branches-editor";
import { ChannelsEditor } from "./channels-editor";
import {
  CheckboxSetting, INPUT, RadioSetting, SelectSetting, Setting, SettingGroup, SMALL_BUTTON, useSetting, Messages,
} from "./controls";
import { DeadlineEditor } from "./deadline-editor";
import { triggerOf } from "./graph";
import { IdPicker } from "./id-picker";
import { anchorsOf, closestAnchor, placeIssues } from "./issues";
import { MappedFields } from "./mapped-fields";
import { withParam } from "./message-text";
import { MessageTextEditor } from "./message-text-editor";
import { readsPath } from "./paths";
import { PeopleEditor, PersonSetting } from "./people-editor";
import { RuleEditor } from "./rule-editor";
import { SettingsProvider, useSettings } from "./settings-context";
import { currentForm, questionsOf, sourcesFor } from "./sources";
import { SubWorkflowSettings } from "./sub-workflow-settings";
import { ACTION_KEYS, runFor, TableSettings } from "./table-settings";
import { useSourceLabels } from "./texts";
import type { NodeSettingsProps } from "./types";
import { WaitSettings } from "./wait-settings";

const TEMPLATE = "system.message";
const MODES: ApprovalMode[] = ["any", "all", "majority", "sequential"];
const REVIEW_STATUSES: ReviewStatus[] = ["in_review", "approved", "rejected"];
const OUTCOMES: EndOutcome[] = ["completed", "approved", "rejected"];

/** The settings of one step (T3.7.3). It keeps no copy of the node: each
 * change goes to the canvas as a whole new one, which always saves. */
export default function NodeSettings(props: NodeSettingsProps) {
  const { node, document, issues, focus, references, onReferences, formFields, stepForms, tables, workflowId, readOnly, onChange } = props;
  const t = useTranslations("workflowSettings");
  const tType = useTranslations("workflows.nodeType");
  const root = useRef<HTMLElement>(null);
  const prefix = useId();
  const labelled = useSourceLabels();
  const anchors = anchorsOf(node, tables);
  const { placed, rest } = placeIssues(issues, anchors);

  const form = currentForm(document, formFields);
  const questions = useMemo(() => questionsOf(form), [form]);
  const hiddenFields = form?.hidden_fields ?? [];
  const nameOf = (kind: keyof WorkflowReferences, id: number) => {
    const names = references[kind];
    return Object.hasOwn(names, id) ? names[id] : t("notAvailable", { id });
  };
  const sources = labelled(sourcesFor(document, node, questions, stepForms, tables), document.nodes);
  const ruleScope: RuleScope = {
    sources,
    hiddenFields,
    reads: readsPath,
    // what the trigger works out is there to be compared
    start: sources.find((s) => s.path.startsWith("fields."))?.path,
    pickId: ({ kind, value, onChange: pick, disabled }) => (
      <IdPicker
        kind={kind === "unit" ? "units" : "roles"}
        label={t(kind === "unit" ? "ruleUnit" : "ruleRole")}
        // 0: a condition just added, which holds for nobody until one is chosen
        value={value === 0 ? null : value}
        placeholder={t("picker.choose")}
        aria-invalid={value === 0 || undefined}
        disabled={disabled}
        onPick={pick}
      />
    ),
  };

  // an issue was clicked: once per click, not again as the node changes
  const answered = useRef<number | null>(null);
  useEffect(() => {
    if (!focus || answered.current === focus.at) return;
    answered.current = focus.at;
    const anchor = closestAnchor(focus.field, anchorsOf(node, tables)) ?? (issues.length > 0 ? "top" : "name");
    const setting =
      root.current?.querySelector<HTMLElement>(`[data-setting="${anchor}"]`) ??
      root.current?.querySelector<HTMLElement>('[data-setting="name"]');
    if (!setting) return;
    setting.scrollIntoView({ block: "center" });
    const control =
      setting.querySelector<HTMLElement>("input:enabled, select:enabled, textarea:enabled") ??
      setting.querySelector<HTMLElement>("button:enabled") ??
      setting;
    control.focus({ preventScroll: true });
  }, [focus, node, issues, tables]);

  return (
    <SettingsProvider
      value={{
        document, node, readOnly, prefix, placed, nameOf, onReferences, questions, hiddenFields, stepForms, tables, ruleScope,
        formState: form ? "known" : triggerOf(document)?.config.form_id == null ? "none" : "unknown",
      }}
    >
      {/* what is being typed or open in one step stays out of the next */}
      <section ref={root} key={node.id} aria-label={t("label", { type: tType(node.type) })} className="flex min-w-0 flex-col gap-5 text-foreground">
        {rest.length > 0 && (
          <ul data-setting="top" tabIndex={-1} className="flex flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground outline-none">
            {rest.map((message) => (
              <li key={message} dir="auto">{message}</li>
            ))}
          </ul>
        )}
        <Setting anchor="name" label={t("name")}>
          {(control) => (
            <input
              {...control}
              dir="auto"
              value={node.name}
              maxLength={120}
              placeholder={tType(node.type)}
              onChange={(e) => onChange({ ...node, name: e.target.value })}
              className={INPUT}
            />
          )}
        </Setting>
        <TypeSettings node={node} workflowId={workflowId} onChange={onChange} />
      </section>
    </SettingsProvider>
  );
}

function TypeSettings({ node, workflowId, onChange }: Pick<NodeSettingsProps, "node" | "workflowId" | "onChange">) {
  switch (node.type) {
    case "trigger":
      return <TriggerSettings {...of(node, onChange)} />;
    case "condition":
      return <BranchesEditor value={node.config.branches} onChange={(branches) => onChange({ ...node, config: { branches } })} />;
    case "approval":
      return <ApprovalSettings {...of(node, onChange)} />;
    case "task":
      return <TaskSettings {...of(node, onChange)} />;
    case "form":
      return <FormSettings {...of(node, onChange)} />;
    case "action":
      return <ActionSettings {...of(node, onChange)} />;
    case "notify":
      return <NotifySettings {...of(node, onChange)} />;
    case "end":
      return <EndSettings {...of(node, onChange)} />;
    case "wait":
      return <WaitSettings {...of(node, onChange)} />;
    case "sub_workflow":
      return <SubWorkflowSettings workflowId={workflowId} {...of(node, onChange)} />;
  }
}

interface ConfigProps<T extends NodeType> {
  config: NodeConfigs[T];
  set: (patch: Partial<NodeConfigs[T]>) => void;
}

/** A node's settings, and how to change some of them. A draft saved before a
 * setting was there comes without it, which is the same as its default. */
function of<T extends NodeType>(node: NodeOf<T>, onChange: NodeSettingsProps["onChange"]): ConfigProps<T> {
  return {
    config: { ...defaultConfig(node.type as T), ...node.config },
    set: (patch) => onChange({ ...node, config: { ...node.config, ...patch } } as NodeSettingsProps["node"]),
  };
}

function TriggerSettings({ config, set }: ConfigProps<"trigger">) {
  const t = useTranslations("workflowSettings.trigger");
  const { readOnly } = useSettings();
  // without an event only another workflow starts it, and then neither of the
  // last two is used. What is set already stays in sight, to be removed
  const byItself = config.events.length > 0;
  return (
    <>
      <SettingGroup anchor="config.events" label={t("events")}>
        <div className="flex flex-col gap-1">
          {TRIGGER_EVENTS.map((event) => (
            <label key={event} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-foreground hover:bg-accent has-disabled:cursor-not-allowed has-disabled:opacity-60">
              <input
                type="checkbox"
                checked={config.events.includes(event)}
                disabled={readOnly}
                onChange={(e) => set({ events: TRIGGER_EVENTS.filter((x) => (x === event ? e.target.checked : config.events.includes(x))) })}
                className="accent-primary"
              />
              {t(EVENT_KEYS[event])}
            </label>
          ))}
        </div>
        {config.events.length === 0 && <p role="status" className="text-xs text-muted-foreground">{t("noEvents")}</p>}
      </SettingGroup>
      <Setting anchor="config.form_id" label={t("form")} hint={t("formHint")}>
        {(control) => (
          <IdPicker
            {...control}
            kind="forms"
            value={config.form_id}
            placeholder={t("chooseForm")}
            clearable
            onPick={(form_id) => set({ form_id })}
            onClear={() => set({ form_id: null })}
          />
        )}
      </Setting>
      {(byItself || config.filter !== null) && (
        <RuleEditor anchor="config.filter" label={t("filter")} hint={t("filterHint")} rule={config.filter} onChange={(filter) => set({ filter })} />
      )}
      {(byItself || Object.keys(config.fields).length > 0) && (
        <MappedFields value={config.fields} onChange={(fields) => set({ fields })} />
      )}
    </>
  );
}

// a message key can't hold a dot
const EVENT_KEYS = {
  "submission.submitted": "submitted",
  "submission.late": "late",
  "submission.graded": "graded",
} as const;

function ApprovalSettings({ config, set }: ConfigProps<"approval">) {
  const t = useTranslations("workflowSettings.approval");
  return (
    <>
      <PeopleEditor
        approvers
        anchor="config.approvers"
        label={t("approvers")}
        hint={t("approversHint")}
        ordered={config.mode === "sequential"}
        value={config.approvers}
        onChange={(approvers) => set({ approvers })}
      />
      <RadioSetting
        anchor="config.mode"
        label={t("mode")}
        value={config.mode}
        options={MODES.map((mode) => ({ value: mode, label: t(`modes.${mode}`), hint: t(`modeHints.${mode}`) }))}
        onChange={(mode) => set({ mode })}
      />
      <RadioSetting
        anchor="config.on_reject"
        label={t("onReject")}
        value={config.on_reject}
        options={(["route", "return"] as const).map((v) => ({ value: v, label: t(`rejects.${v}`), hint: t(`rejectHints.${v}`) }))}
        onChange={(on_reject) => set({ on_reject })}
      />
      <CheckboxSetting
        anchor="config.comment_required_on_reject"
        label={t("commentRequired")}
        checked={config.comment_required_on_reject}
        onChange={(comment_required_on_reject) => set({ comment_required_on_reject })}
      />
      <DeadlineEditor value={config.deadline} mode={config.mode} channels={config.channels} onChange={(deadline) => set({ deadline })} />
      <ChannelsEditor value={config.channels} hint={t("channelsHint")} onChange={(channels) => set({ channels })} />
    </>
  );
}

function TaskSettings({ config, set }: ConfigProps<"task">) {
  const t = useTranslations("workflowSettings.task");
  return (
    <>
      <PeopleEditor anchor="config.assignees" label={t("assignees")} hint={t("assigneesHint")} value={config.assignees} onChange={(assignees) => set({ assignees })} />
      <Setting anchor="config.instructions" label={t("instructions")} hint={t("instructionsHint", { count: config.instructions.length, max: 2000 })}>
        {(control) => (
          <textarea {...control} dir="auto" rows={5} maxLength={2000} value={config.instructions} onChange={(e) => set({ instructions: e.target.value })} className={INPUT} />
        )}
      </Setting>
      <DeadlineEditor value={config.deadline} channels={config.channels} onChange={(deadline) => set({ deadline })} />
      <ChannelsEditor value={config.channels} hint={t("channelsHint")} onChange={(channels) => set({ channels })} />
    </>
  );
}

function FormSettings({ config, set }: ConfigProps<"form">) {
  const t = useTranslations("workflowSettings.form");
  const tTask = useTranslations("workflowSettings.task");
  return (
    <>
      <Setting anchor="config.form_id" label={t("form")} hint={t("formHint")}>
        {(control) => (
          <IdPicker {...control} kind="forms" value={config.form_id} placeholder={t("chooseForm")} clearable onPick={(form_id) => set({ form_id })} onClear={() => set({ form_id: null })} />
        )}
      </Setting>
      <PersonSetting anchor="config.assignee" label={t("assignee")} value={config.assignee} onChange={(assignee) => set({ assignee })} />
      <Setting anchor="config.instructions" label={tTask("instructions")} hint={tTask("instructionsHint", { count: config.instructions.length, max: 2000 })}>
        {(control) => (
          <textarea {...control} dir="auto" rows={5} maxLength={2000} value={config.instructions} onChange={(e) => set({ instructions: e.target.value })} className={INPUT} />
        )}
      </Setting>
      <DeadlineEditor value={config.deadline} channels={config.channels} onChange={(deadline) => set({ deadline })} />
      <ChannelsEditor value={config.channels} hint={tTask("channelsHint")} onChange={(channels) => set({ channels })} />
    </>
  );
}

function ActionSettings({ config, set }: ConfigProps<"action">) {
  const t = useTranslations("workflowSettings.action");
  const { run } = config;
  return (
    <>
      {/* a step with nothing chosen offers the review status, as it always did */}
      <SelectSetting
        anchor="config.run.action"
        label={t("action")}
        value={run?.action ?? "submission.set_review_status"}
        options={ACTIONS.map((action) => ({ value: action, label: t(`actions.${ACTION_KEYS[action]}`) }))}
        onChange={(action) => set({ run: runFor(action, run) })}
      />
      {run && run.action !== "submission.set_review_status" ? (
        <TableSettings run={run} onChange={(next) => set({ run: next })} />
      ) : (
        <RadioSetting
          anchor="config.run"
          label={t("status")}
          hint={t("statusHint")}
          value={run?.status ?? null}
          options={REVIEW_STATUSES.map((status) => ({ value: status, label: t(`statuses.${status}`) }))}
          onChange={(status) => set({ run: { action: "submission.set_review_status", status } })}
        />
      )}
    </>
  );
}

function NotifySettings({ config, set }: ConfigProps<"notify">) {
  const t = useTranslations("workflowSettings.notify");
  const { readOnly } = useSettings();
  const template = useSetting("config.template", false);
  const param = (name: "title" | "body") => ({
    param: name,
    rule: config.params[name],
    onChange: (rule: Rule | undefined) => set({ template: TEMPLATE, params: withParam(config.params, name, rule) }),
  });
  return (
    <>
      <PeopleEditor anchor="config.recipients" label={t("recipients")} hint={t("recipientsHint")} value={config.recipients} onChange={(recipients) => set({ recipients })} />
      {/* only one written by the API can name another */}
      {config.template !== TEMPLATE && (
        <div data-setting="config.template" tabIndex={-1} className="flex flex-col gap-2 outline-none">
          <p className="text-sm text-foreground">{t("otherTemplate")}</p>
          <Messages id={template.id} messages={template.messages} />
          {!readOnly && (
            <button type="button" onClick={() => set({ template: TEMPLATE })} aria-describedby={template.describedBy} className={SMALL_BUTTON}>
              {t("useText")}
            </button>
          )}
        </div>
      )}
      <MessageTextEditor {...param("title")} />
      <MessageTextEditor {...param("body")} long />
      <ChannelsEditor value={config.channels} onChange={(channels) => set({ channels })} />
    </>
  );
}

function EndSettings({ config, set }: ConfigProps<"end">) {
  const t = useTranslations("workflowSettings.end");
  return (
    <>
      <RadioSetting
        anchor="config.outcome"
        label={t("outcome")}
        value={config.outcome}
        options={OUTCOMES.map((outcome) => ({ value: outcome, label: t(`outcomes.${outcome}`), hint: t(`outcomeHints.${outcome}`) }))}
        onChange={(outcome) => set({ outcome })}
      />
      {config.outcome !== "completed" && <ChannelsEditor value={config.channels} hint={t("channelsHint")} onChange={(channels) => set({ channels })} />}
    </>
  );
}
