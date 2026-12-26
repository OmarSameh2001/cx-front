"use client";

import type { DragEvent } from "react";
import { Plus, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { MAX_NODES, NOT_RUNNABLE, PALETTE, type NodeType, type WorkflowDocument } from "@/dto/workflow/document";
import { hasTrigger } from "@/utils/workflow/document-edit";
import { StepIcon } from "./step-icon";

/** What a step dragged from the palette carries: its type and nothing else. */
export const DRAG_TYPE = "application/x-workflow-step";

/** The types of step to add: a click puts one in view, a drag puts it where it's dropped. */
export function Palette({ document, onAdd }: { document: WorkflowDocument; onAdd: (type: NodeType) => void }) {
  const t = useTranslations("workflowCanvas.palette");
  const tn = useTranslations("workflows.nodeType");
  const full = document.nodes.length >= MAX_NODES;
  // a workflow starts in one place
  const types = PALETTE.filter((type) => type !== "trigger" || !hasTrigger(document));

  const drag = (event: DragEvent, type: NodeType) => {
    event.dataTransfer.setData(DRAG_TYPE, type);
    event.dataTransfer.effectAllowed = "copy";
  };

  return (
    <div className="flex flex-col gap-2 p-3">
      <h2 className="text-sm font-semibold text-foreground">{t("title")}</h2>
      <p className="hidden text-xs text-muted-foreground lg:block">{t("hint")}</p>
      {full && <p role="status" className="text-xs text-destructive">{t("full", { max: MAX_NODES })}</p>}
      <ul className="grid grid-cols-2 gap-2 lg:grid-cols-1">
        {types.map((type) => (
          <li key={type}>
            <button
              type="button"
              draggable={!full}
              disabled={full}
              onDragStart={(e) => drag(e, type)}
              onClick={() => onAdd(type)}
              aria-label={NOT_RUNNABLE.has(type) ? t("addNotRunnable", { type: tn(type) }) : t("add", { type: tn(type) })}
              title={NOT_RUNNABLE.has(type) ? t("notRunnable") : undefined}
              className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-start text-sm text-card-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-card"
            >
              <StepIcon type={type} />
              <span className="min-w-0 flex-1">{tn(type)}</span>
              {NOT_RUNNABLE.has(type) ? (
                <TriangleAlert className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : (
                <Plus className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
