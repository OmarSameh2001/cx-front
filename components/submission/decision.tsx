"use client";

// What came of a response, for the one who sent it (B2): from its review or
// the approval of a workflow. Whoever decided is not named.

import { CircleCheck, CircleX, Clock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import type { SubmissionDecision } from "@/dto/submission/submission";
import { formatDateTime } from "@/utils/helper/dates";

const LOOK = {
  pending: { icon: Clock, className: "text-muted-foreground" },
  approved: { icon: CircleCheck, className: "text-primary" },
  rejected: { icon: CircleX, className: "text-destructive" },
};

function Status({ status }: { status: SubmissionDecision["status"] }) {
  const t = useTranslations("submissions.decision");
  const { icon: Icon, className } = LOOK[status];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <Icon className={`h-4 w-4 shrink-0 ${className}`} aria-hidden="true" />
      {t(status)}
    </span>
  );
}

/** In a row of the list: the reason is cut short, and whole on the response's own page. */
export function DecisionCell({ decision }: { decision: SubmissionDecision | null | undefined }) {
  if (!decision) return <>—</>;
  return (
    <div className="mx-auto flex max-w-64 flex-col items-center gap-0.5 text-sm">
      <Status status={decision.status} />
      {decision.reason && (
        <span dir="auto" title={decision.reason} className="block max-w-full truncate text-xs text-muted-foreground">{decision.reason}</span>
      )}
    </div>
  );
}

export function DecisionPanel({ decision }: { decision: SubmissionDecision }) {
  const t = useTranslations("submissions.decision");
  const locale = useLocale();
  return (
    <section aria-labelledby="decision-title" className="flex flex-col gap-2 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm">
      <h2 id="decision-title" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("title")}</h2>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-base font-semibold text-foreground"><Status status={decision.status} /></span>
        {decision.decided_at && <span className="text-xs text-muted-foreground">{formatDateTime(decision.decided_at, locale)}</span>}
      </div>
      {decision.status === "pending" && <p className="text-sm text-muted-foreground">{t("pendingHint")}</p>}
      {decision.status === "rejected" && (
        <div className="text-sm text-foreground">
          <span className="text-muted-foreground">{t("reason")} </span>
          {decision.reason ? <bdi className="whitespace-pre-line break-words">{decision.reason}</bdi> : t("noReason")}
        </div>
      )}
    </section>
  );
}
