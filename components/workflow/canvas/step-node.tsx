"use client";

import { createContext, memo, useContext, useEffect, useEffectEvent } from "react";
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import { CircleAlert, CircleDot, CircleX, Hourglass, OctagonX } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { outputPorts } from "@/dto/workflow/document";
import type { WorkflowReferences } from "@/dto/workflow/workflow";
import { directionOf } from "@/i18n/locales";
import { NODE_WIDTH, nodeWidth, PORT_WIDTH } from "@/utils/workflow/document-edit";
import type { StepFlowNode } from "@/utils/workflow/flow-map";
import { StepIcon } from "./step-icon";
import { usePlainPortLabel, usePortLabel, useStepSummary } from "./texts";

/** The names of what the steps refer to, for the line on each of them. */
export const ReferencesContext = createContext<WorkflowReferences>({
  forms: {}, roles: {}, units: {}, employees: {}, workflows: {}, tables: {},
});

const HERE = { waiting: Hourglass, running: CircleDot, failed: CircleX, stopped: OctagonX };

/** A step on the canvas: what it is, what it's set to and its ways out. */
export const StepNode = memo(function StepNode({ id, data, selected, isConnectable }: NodeProps<StepFlowNode>) {
  const { step, title, issues, mark } = data;
  const tp = useTranslations("workflowCanvas.path");
  const Here = mark && mark !== "off" && mark.state ? HERE[mark.state] : null;
  const tn = useTranslations("workflows.nodeType");
  // the canvas is left to right in every language; what is written isn't
  const dir = directionOf(useLocale());
  const portLabel = usePortLabel();
  const plainLabel = usePlainPortLabel();
  const summarise = useStepSummary(useContext(ReferencesContext));
  const summary = data.ports ? null : summarise(step);
  const ports = data.ports ?? outputPorts(step);

  // React Flow measures where the ports are only when the step's size changes
  const updateInternals = useUpdateNodeInternals();
  const portsMoved = useEffectEvent(() => updateInternals(id));
  const order = ports.join(" ");
  useEffect(() => portsMoved(), [order]);

  return (
    <div
      style={{ width: data.ports ? Math.max(NODE_WIDTH, ports.length * PORT_WIDTH) : nodeWidth(step) }}
      className={[
        "workflow-step rounded-lg border-2 bg-card text-card-foreground shadow-sm transition-colors hover:bg-accent",
        selected ? "border-primary" : issues > 0 ? "border-destructive" : "border-border",
        mark === "off" ? "border-dashed opacity-50" : "",
      ].join(" ")}
    >
      {step.type !== "trigger" && <Handle type="target" position={Position.Top} isConnectable={isConnectable} />}
      {mark && mark !== "off" && (mark.numbers || mark.state) && (
        <div dir={dir} className="absolute -top-3 start-2 flex items-center gap-1 rounded-full border-2 border-card bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">
          {Here && <Here className="h-3 w-3" aria-hidden="true" />}
          {mark.numbers && <span>{tp("visit", { numbers: mark.numbers })}</span>}
          {mark.state && <span>{tp(mark.state)}</span>}
        </div>
      )}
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
        {summary !== null && <p className="truncate text-xs text-muted-foreground" title={summary}>{summary}</p>}
      </div>
      {ports.length > 0 && (
        <div className="flex">
          {ports.map((port) => {
            // without settings a branch has no name, and none may be read
            const label = data.ports ? plainLabel(port) : portLabel(step, port);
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
