"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import VersionsPanel from "@/components/workflow/versions/versions-panel";
import type { WorkflowRead } from "@/dto/workflow/workflow";
import { WorkflowService } from "@/services/workflow/workflows";
import { useDialog } from "./use-dialog";
import { showErrorToast } from "@/utils/toaster/toaster";

const service = new WorkflowService();

/** A workflow's version history, from the list. */
export function HistoryDialog({ id, name, onClose }: { id: number; name: string; onClose: () => void }) {
  const t = useTranslations("workflows.list");
  const tc = useTranslations("common");
  const [workflow, setWorkflow] = useState<WorkflowRead | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);

  useEffect(() => {
    let cancelled = false;
    service
      .getById(id)
      .then((w) => !cancelled && setWorkflow(w))
      .catch((e) => {
        if (cancelled) return;
        showErrorToast(e instanceof Error ? e.message : t("historyFailed"));
        onClose();
      });
    return () => {
      cancelled = true;
    };
  }, [id, onClose, t]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("historyTitle", { name })}
        className="w-full max-w-lg max-h-full overflow-y-auto rounded-lg bg-card border border-border shadow-lg flex flex-col"
      >
        {workflow ? (
          <VersionsPanel workflow={workflow} onClose={onClose} />
        ) : (
          <div className="p-6 flex items-center justify-between gap-3 text-sm text-muted-foreground">
            <LoadingLabel label={tc("loading")} />
            <button
              type="button"
              onClick={onClose}
              aria-label={tc("close")}
              className="p-1.5 rounded-md hover:text-foreground hover:bg-accent"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
