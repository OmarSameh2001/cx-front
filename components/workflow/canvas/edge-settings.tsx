"use client";

import { useId } from "react";
import { CircleAlert, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import type { WorkflowDocument, WorkflowEdge } from "@/dto/workflow/document";
import type { WorkflowIssue } from "@/dto/workflow/workflow";
import { closesLoop } from "@/utils/workflow/document-edit";
import { deleteButton, field } from "./styles";
import { usePortLabel } from "./texts";

const MAX_PASSES = 20;

/** The chosen connection: what it joins, and how often it may be taken when it leads back. */
export function EdgeSettings({
  edge, document, names, issues, readOnly, onMaxPasses, onDelete,
}: {
  edge: WorkflowEdge;
  document: WorkflowDocument;
  names: Record<string, string>;
  issues: WorkflowIssue[];
  readOnly: boolean;
  onMaxPasses: (maxPasses: number | null) => void;
  onDelete: () => void;
}) {
  const t = useTranslations("workflowCanvas.edge");
  const portLabel = usePortLabel();
  const base = useId();
  const source = document.nodes.find((n) => n.id === edge.source);
  const port = source ? portLabel(source, edge.port) : null;
  // nothing else limits the loop it closes: it needs a number
  const needed = closesLoop(document, edge);

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-sm font-semibold text-foreground">{t("title")}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t("from")}</dt>
        <dd className="break-words"><bdi>{names[edge.source]}</bdi></dd>
        {port !== null && (
          <>
            <dt className="text-muted-foreground">{t("when")}</dt>
            <dd className="break-words"><bdi>{port}</bdi></dd>
          </>
        )}
        <dt className="text-muted-foreground">{t("to")}</dt>
        <dd className="break-words"><bdi>{names[edge.target]}</bdi></dd>
      </dl>
      {issues.map((issue, i) => (
        <p key={i} className="flex items-start gap-1.5 text-sm text-destructive">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {issue.message}
        </p>
      ))}
      {(needed || edge.max_passes !== null) && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${base}-passes`} className="text-sm font-medium text-foreground">{t("maxPasses")}</label>
          <select
            id={`${base}-passes`}
            aria-describedby={`${base}-hint`}
            className={field}
            disabled={readOnly}
            value={edge.max_passes ?? ""}
            onChange={(e) => onMaxPasses(e.target.value === "" ? null : Number(e.target.value))}
          >
            {(!needed || edge.max_passes === null) && <option value="">{needed ? t("choose") : t("noLimit")}</option>}
            {Array.from({ length: MAX_PASSES }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>{t("times", { count: n })}</option>
            ))}
          </select>
          <p id={`${base}-hint`} className="text-xs text-muted-foreground">{t("maxPassesHint")}</p>
        </div>
      )}
      {!readOnly && (
        <button type="button" className={deleteButton} onClick={onDelete}>
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          {t("delete")}
        </button>
      )}
    </div>
  );
}
