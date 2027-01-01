"use client";

import { useTranslations } from "next-intl";

import { ACTION_KEYS } from "@/components/workflow/settings/table-settings";
import { outputPorts, tableRunOf, type WorkflowNode } from "@/dto/workflow/document";
import type { WorkflowReferences } from "@/dto/workflow/workflow";

/** What a way out of a step is called; null for the only one of a step that just goes on. */
export function usePortLabel(): (node: WorkflowNode, port: string) => string | null {
  const t = useTranslations("workflowCanvas.port");
  return (node, port) => {
    if (node.type === "condition") {
      const at = node.config.branches.findIndex((b) => b.id === port);
      if (at >= 0) return node.config.branches[at].label.trim() || t("branch", { number: at + 1 });
    }
    if (node.type === "wait" && port === "next" && outputPorts(node).length > 1) return t("happened");
    if (port === "timeout") return t("timeout");
    if (port === "default") return t("otherwise");
    if (port === "approved") return t("approved");
    if (port === "rejected") return t("rejected");
    if (port === "returned") return t("returned");
    return port === "next" ? null : port;
  };
}

/** The same where the step's settings aren't known (a run's path): a branch's own name isn't. */
export function usePlainPortLabel(): (port: string) => string | null {
  const t = useTranslations("workflowCanvas.port");
  return (port) => {
    if (port === "default") return t("otherwise");
    return port === "timeout" || port === "approved" || port === "rejected" || port === "returned" ? t(port) : null;
  };
}

/** One line on what a step is set to. */
export function useStepSummary(references: WorkflowReferences): (node: WorkflowNode) => string {
  const t = useTranslations("workflowCanvas.summary");
  const named = (kind: keyof WorkflowReferences, id: number | null, none: string) =>
    // one without a name says only that: not whether it was deleted or isn't theirs
    id === null ? none : (references[kind]?.[id] ?? t("notAvailable", { id: `#${id}` }));
  return (node) => {
    switch (node.type) {
      case "trigger":
        return node.config.events.length === 0 ? t("byWorkflow") : named("forms", node.config.form_id, t("noForm"));
      case "form":
        return named("forms", node.config.form_id, t("noForm"));
      case "sub_workflow":
        return named("workflows", node.config.workflow_id, t("noWorkflow"));
      case "condition":
        return t("branches", { count: node.config.branches.length });
      case "approval":
        return t("approvers", { count: node.config.approvers.length });
      case "task":
        return t("assignees", { count: node.config.assignees.length });
      case "notify":
        return t("recipients", { count: node.config.recipients.length });
      case "action": {
        const table = tableRunOf(node);
        if (table) {
          return t(`table.${ACTION_KEYS[table.action]}`, { table: named("tables", table.table_id, t("noTable")) });
        }
        const run = node.config.run;
        return run?.action === "submission.set_review_status" && run.status ? t(`status.${run.status}`) : t("noAction");
      }
      case "wait":
        if (node.config.event) return t(node.config.event === "submission.graded" ? "waitGraded" : "waitReviewed");
        if (node.config.duration) return t(`wait.${node.config.duration.unit}`, { count: node.config.duration.amount });
        return node.config.until ? t("waitUntil") : t("noWait");
      case "end":
        return t(`outcome.${node.config.outcome}`);
    }
  };
}
