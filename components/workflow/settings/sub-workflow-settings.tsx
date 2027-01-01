"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { SubWorkflowConfig } from "@/dto/workflow/document";
import type { WorkflowInputs } from "@/dto/workflow/workflow";
import { HttpError } from "@/services/http";
import { WorkflowService } from "@/services/workflow/workflows";
import type { Rule } from "@/utils/rules/engine";
import { Setting, SettingGroup } from "./controls";
import { triggerOf } from "./graph";
import { LookupPicker } from "./id-picker";
import { useSettings } from "./settings-context";
import { useValueOptions, ValueSetting } from "./value-setting";

const service = new WorkflowService();
// each one listed is asked what it reads
const LIMIT = 30;

/** Which published workflow the step runs, and what it passes to it. */
export function SubWorkflowSettings({
  workflowId, config, set,
}: {
  workflowId: number;
  config: SubWorkflowConfig;
  set: (patch: Partial<SubWorkflowConfig>) => void;
}) {
  const t = useTranslations("workflowSettings.subWorkflow");
  const { document, nameOf, onReferences, readOnly } = useSettings();
  const formId = triggerOf(document)?.config.form_id ?? null;
  const chosen = config.workflow_id;

  // only what this one can start: published, started by no event, and of this form or of any
  const find = useCallback(
    async (q?: string) => {
      const page = await service.list({ status: "live", q, limit: LIMIT });
      const others = page.items.filter((w) => w.id !== workflowId);
      const read = await Promise.all(others.map((w) => service.inputs(w.id).catch(() => null)));
      return others
        .filter((_, i) => {
          const found = read[i];
          return found !== null && !found.starts_by_itself && (found.form_id === null || found.form_id === formId);
        })
        .map((w) => ({ id: w.id, name: w.name }));
    },
    [workflowId, formId],
  );

  return (
    <>
      <Setting anchor="config.workflow_id" label={t("workflow")} hint={t("workflowHint")}>
        {(control) => (
          <LookupPicker
            {...control}
            kind="workflows"
            find={find}
            value={chosen}
            name={chosen === null ? null : nameOf("workflows", chosen)}
            placeholder={t("choose")}
            disabled={readOnly}
            onPick={(id, name) => {
              onReferences("workflows", id, name);
              if (id !== chosen) set({ workflow_id: id, inputs: {} });
            }}
          />
        )}
      </Setting>
      {chosen !== null && <Inputs key={chosen} id={chosen} config={config} set={set} />}
    </>
  );
}

function Inputs({ id, config, set }: { id: number; config: SubWorkflowConfig; set: (patch: Partial<SubWorkflowConfig>) => void }) {
  const t = useTranslations("workflowSettings.subWorkflow");
  const options = useValueOptions();
  const [read, setRead] = useState<WorkflowInputs | "notLive" | "failed" | null>(null);
  useEffect(() => {
    let cancelled = false;
    service
      .inputs(id)
      .then((found) => !cancelled && setRead(found))
      .catch((e) => !cancelled && setRead(e instanceof HttpError && e.code === "workflows.not_live" ? "notLive" : "failed"));
    return () => {
      cancelled = true;
    };
  }, [id]);

  const values = config.inputs ?? {};
  const known = typeof read === "object" && read !== null ? read : null;
  // what it reads, then what is passed that it doesn't
  const names = [...(known?.inputs ?? []), ...Object.keys(values).filter((name) => !known?.inputs.includes(name))];
  const setValue = (name: string, rule: Rule | undefined) => {
    const next = { ...values };
    if (rule === undefined) delete next[name];
    else next[name] = rule;
    set({ inputs: next });
  };

  return (
    <SettingGroup anchor="config.inputs" label={t("inputs")} hint={t("inputsHint")}>
      {read === null && <LoadingLabel label={t("loading")} />}
      {(read === "notLive" || read === "failed") && <p role="status" className="text-xs text-destructive">{t(read)}</p>}
      {known?.starts_by_itself && <p role="status" className="text-xs text-destructive">{t("startsByItself")}</p>}
      {known && names.length === 0 && <p className="text-xs text-muted-foreground">{t("noInputs")}</p>}
      {names.map((name) => (
        <ValueSetting
          key={name}
          anchor={`config.inputs.${name}`}
          label={name}
          hint={known && !known.inputs.includes(name) ? t("unread") : undefined}
          rule={Object.hasOwn(values, name) ? values[name] : undefined}
          options={options}
          optional={t("notPassed")}
          onChange={(rule) => setValue(name, rule)}
        />
      ))}
    </SettingGroup>
  );
}
