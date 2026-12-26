"use client";

import { createContext, memo, useContext, useEffect, useEffectEvent } from "react";
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { NOT_RUNNABLE, outputPorts } from "@/dto/workflow/document";
import type { WorkflowReferences } from "@/dto/workflow/workflow";
import { directionOf } from "@/i18n/locales";
import { nodeWidth } from "@/utils/workflow/document-edit";
import type { StepFlowNode } from "@/utils/workflow/flow-map";
import { StepIcon } from "./step-icon";
import { usePortLabel, useStepSummary } from "./texts";

/** The names of what the steps refer to, for the line on each of them. */
export const ReferencesContext = createContext<WorkflowReferences>({
  forms: {}, roles: {}, units: {}, employees: {}, workflows: {},
});

/** A step on the canvas: what it is, what it's set to and its ways out. */
export const StepNode = memo(function StepNode({ id, data, selected, isConnectable }: NodeProps<StepFlowNode>) {
  const { step, title, issues } = data;
  const t = useTranslations("workflowCanvas");
  const tn = useTranslations("workflows.nodeType");
  // the canvas is left to right in every language; what is written isn't
  const dir = directionOf(useLocale());
  const portLabel = usePortLabel();
  const summary = useStepSummary(useContext(ReferencesContext))(step);
  const ports = outputPorts(step);

  // React Flow measures where the ports are only when the step's size changes
  const updateInternals = useUpdateNodeInternals();
  const portsMoved = useEffectEvent(() => updateInternals(id));
  const order = ports.join(" ");
  useEffect(() => portsMoved(), [order]);

  return (
    <div
      style={{ width: nodeWidth(step) }}
      className={[
        "workflow-step rounded-lg border-2 bg-card text-card-foreground shadow-sm transition-colors hover:bg-accent",
        selected ? "border-primary" : issues > 0 ? "border-destructive" : "border-border",
      ].join(" ")}
    >
      {step.type !== "trigger" && <Handle type="target" position={Position.Top} isConnectable={isConnectable} />}
      <div dir={dir} className="flex flex-col gap-1 px-3 pb-2 pt-3">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <StepIcon type={step.type} />
          <span className="flex-1 truncate">{tn(step.type)}</span>
          {issues > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-destructive px-1.5 py-0.5 font-medium text-destructive-foreground">
              <CircleAlert className="h-3 w-3" aria-hidden="true" />
              {issues}
            </span>
          )}
        </div>
        <p className="truncate text-sm font-semibold" title={title}>{title}</p>
        <p className="truncate text-xs text-muted-foreground" title={summary}>{summary}</p>
        {NOT_RUNNABLE.has(step.type) && (
          <p className="flex items-start gap-1.5 rounded-md bg-warning px-2 py-1 text-xs text-warning-foreground">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t("notRunnable")}
          </p>
        )}
      </div>
      {ports.length > 0 && (
        <div className="flex">
          {ports.map((port) => {
            const label = portLabel(step, port);
            return (
              <div key={port} className="relative min-w-0 flex-1 px-1.5 pb-3 text-center">
                {label !== null && (
                  <span dir={dir} title={label} className="block truncate border-t border-border pt-1 text-xs font-medium">
                    <bdi>{label}</bdi>
                  </span>
                )}
                <Handle
                  id={port}
                  type="source"
                  position={Position.Bottom}
                  isConnectable={isConnectable}
                  title={label ?? undefined}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
