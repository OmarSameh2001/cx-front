"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import type { WorkflowIssue } from "@/dto/workflow/workflow";
import { HttpError } from "@/services/http";
import { WorkflowService } from "@/services/workflow/workflows";

const service = new WorkflowService();
const NONE: WorkflowIssue[] = [];

/**
 * What the saved draft still needs before it can be published (T3.7.4).
 * While the list is open it is asked for again after each save; closing it
 * drops it, so nothing old stays on the steps.
 */
export function useIssues({ id, etag, onGone }: { id: number; etag: string | null; onGone: () => void }) {
  const t = useTranslations("workflowCanvas.issues");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(0);
  const [result, setResult] = useState<{ of: string; issues: WorkflowIssue[]; failed: string | null } | null>(null);
  // the messages come in the page's language
  const wanted = `${etag}|${asked}|${locale}`;

  const failed = useEffectEvent((e: unknown) => {
    if (e instanceof HttpError && e.status === 404) return onGone();
    setResult({ of: wanted, issues: NONE, failed: e instanceof Error ? e.message : t("failed") });
  });
  useEffect(() => {
    if (!open || etag === null) return;
    let cancelled = false;
    service
      .check(id)
      .then((issues) => !cancelled && setResult({ of: wanted, issues, failed: null }))
      .catch((e) => !cancelled && failed(e));
    return () => {
      cancelled = true;
    };
  }, [open, id, etag, wanted]);

  return {
    open,
    checking: open && result?.of !== wanted,
    known: open && result !== null,
    issues: open && result ? result.issues : NONE,
    failed: open && result ? result.failed : null,
    ask: () => {
      setOpen(true);
      setAsked((n) => n + 1);
    },
    close: () => {
      setOpen(false);
      setResult(null);
    },
  };
}
export type Issues = ReturnType<typeof useIssues>;
