"use client";

import { memo } from "react";
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, useInternalNode, type EdgeProps } from "@xyflow/react";
import { CircleAlert, Repeat } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { directionOf } from "@/i18n/locales";
import type { StepFlowEdge } from "@/utils/workflow/flow-map";

/** The way from one step to the next. One that leads back up goes around the steps, not over them. */
export const StepEdge = memo(function StepEdge(props: EdgeProps<StepFlowEdge>) {
  const { id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data, selected } =
    props;
  const t = useTranslations("workflowCanvas.edge");
  const dir = directionOf(useLocale());
  const from = useInternalNode(source);
  const to = useInternalNode(target);

  const up = targetY - 20 <= sourceY + 20;
  const right = Math.max(
    ...[from, to].map((n) => (n ? n.internals.positionAbsolute.x + (n.measured.width ?? 0) : -Infinity)),
    sourceX,
    targetX
  );
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition,
    borderRadius: 8,
    centerX: up ? right + 32 + (data?.lane ?? 0) * 14 : undefined,
  });
  const passes = data?.passes ?? null;
  const issues = data?.issues ?? 0;

  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={28} />
      {(passes !== null || issues > 0) && (
        <EdgeLabelRenderer>
          {/* a click goes through to the line under it, which selects it */}
          <div
            dir={dir}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            className={[
              "pointer-events-none absolute flex items-center gap-1.5 whitespace-nowrap rounded-full border bg-card px-2 py-0.5 text-xs font-medium",
              selected ? "border-primary text-primary" : "border-border text-card-foreground",
            ].join(" ")}
          >
            {passes !== null && (
              <span className="inline-flex items-center gap-1">
                <Repeat className="h-3 w-3" aria-hidden="true" />
                {t("passes", { count: passes })}
              </span>
            )}
            {issues > 0 && (
              <span className="inline-flex items-center gap-1 text-destructive">
                <CircleAlert className="h-3 w-3" aria-hidden="true" />
                {issues}
              </span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
