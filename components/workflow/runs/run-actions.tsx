"use client";

// Trying a run again, or stopping it for good: the same in the list and on its path.

import { useState } from "react";
import { Ban, Loader2, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";

import type { WorkflowRun } from "@/dto/workflow/instance";
import { WorkflowRunService } from "@/services/workflow/runs";
import { showConfirmToast, showLoadingError, showLoadingSuccess, showLoadingToast } from "@/utils/toaster/toaster";

const service = new WorkflowRunService();

const rowButton =
  "inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11";

type Action = "retry" | "cancel";
type Run = Pick<WorkflowRun, "id" | "status" | "workflow_name">;

export function useRunActions(onDone: () => void) {
  const t = useTranslations("workflows.runs");
  const [busy, setBusy] = useState<{ id: number; action: Action } | null>(null);

  async function act(run: Run, action: Action) {
    setBusy({ id: run.id, action });
    const toastId = showLoadingToast(t(`${action}.working`));
    try {
      await service[action](run.id);
      showLoadingSuccess(toastId, t(`${action}.done`));
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : t(`${action}.failed`));
    } finally {
      setBusy(null);
      onDone();
    }
  }

  return {
    busy,
    retry: (run: Run) => void act(run, "retry"),
    askToCancel: (run: Run) =>
      showConfirmToast({
        title: t("cancel.title"),
        message: t("cancel.body", { name: run.workflow_name }),
        confirmText: t("cancel.confirm"),
        cancelText: t("cancel.keep"),
        onConfirm: () => void act(run, "cancel"),
      }),
  };
}

/** The buttons for a run in this state. Show them only with workflows:publish. */
export function RunActions({ run, busy, onRetry, onCancel }: {
  run: Run;
  busy: { id: number; action: Action } | null;
  onRetry: (run: Run) => void;
  onCancel: (run: Run) => void;
}) {
  const t = useTranslations("workflows.runs");
  const doing = (action: Action) => busy?.id === run.id && busy.action === action;
  return (
    <>
      {run.status === "failed" && (
        <button
          type="button"
          onClick={() => onRetry(run)}
          disabled={busy !== null}
          aria-busy={doing("retry")}
          aria-label={t("retry.label", { id: String(run.id) })}
          className={rowButton}
        >
          {doing("retry") ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {t("retry.button")}
        </button>
      )}
      {(run.status === "failed" || run.status === "running" || run.status === "waiting") && (
        <button
          type="button"
          onClick={() => onCancel(run)}
          disabled={busy !== null}
          aria-busy={doing("cancel")}
          aria-label={t("cancel.label", { id: String(run.id) })}
          className={`${rowButton} hover:text-destructive`}
        >
          {doing("cancel") ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {t("cancel.button")}
        </button>
      )}
    </>
  );
}
