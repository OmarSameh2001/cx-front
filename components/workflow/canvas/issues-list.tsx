"use client";

import { CircleAlert, CircleCheck, RefreshCw, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import type { WorkflowIssue } from "@/dto/workflow/workflow";
import { button, iconButton } from "./styles";
import type { Issues } from "./use-issues";

/** What to fix before publishing (T3.7.4). Each entry leads to its step or connection. */
export function IssuesList({
  list, names, unsaved, onPick,
}: {
  list: Issues;
  names: Record<string, string>;
  /** the page holds edits the list doesn't know about */
  unsaved: boolean;
  onPick: (issue: WorkflowIssue) => void;
}) {
  const t = useTranslations("workflowCanvas.issues");
  const tc = useTranslations("common");
  const { issues, checking, known, failed } = list;

  return (
    <section aria-label={t("title")} className="nokey flex max-h-56 shrink-0 flex-col border-t border-border bg-card text-card-foreground">
      <div className="flex items-center gap-2 px-3 py-2">
        <h2 className="text-sm font-semibold">{t("title")}</h2>
        <span role="status" className="flex-1 text-xs text-muted-foreground">
          {checking ? (
            <LoadingLabel label={t("checking")} />
          ) : unsaved ? (
            t("stale")
          ) : known && !failed ? (
            t("count", { count: issues.length })
          ) : null}
        </span>
        <button type="button" className={iconButton} onClick={list.close} aria-label={t("close")} title={t("close")}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 overflow-y-auto px-3 pb-3">
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            {failed}
            <button type="button" className={button} onClick={list.ask} disabled={checking}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {tc("retry")}
            </button>
          </div>
        ) : known && issues.length === 0 && !checking ? (
          <p className="flex items-center gap-2 text-sm">
            <CircleCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            {t("none")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {issues.map((issue, i) => {
              const step = issue.node_id === null ? undefined : names[issue.node_id];
              const row = (
                <>
                  <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    {step !== undefined && <bdi className="font-medium">{step}: </bdi>}
                    {issue.message}
                  </span>
                </>
              );
              return (
                <li key={i}>
                  {issue.node_id === null && issue.edge_id === null ? (
                    // about the whole workflow: there is nowhere to go
                    <p className="flex items-start gap-2 px-2 py-1.5 text-sm">{row}</p>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onPick(issue)}
                      className="flex min-h-9 w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent"
                    >
                      {row}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
