"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { TaskHistoryEntry } from "@/dto/workflow/task";
import { Deadline, useOutcomeLabel, usePerson, useWhen } from "./task-text";

export function TaskHistoryPanel({
  entries, loading, failed, currentId, onRetry,
}: {
  entries: TaskHistoryEntry[] | null;
  loading: boolean;
  failed: boolean;
  currentId: number;
  onRetry: () => void;
}) {
  const t = useTranslations("tasks");
  const person = usePerson();
  const when = useWhen();
  const outcomeLabel = useOutcomeLabel();

  return (
    <details className="group rounded-lg border border-border bg-card text-card-foreground shadow-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg p-4 text-sm font-semibold text-foreground transition-colors hover:bg-accent">
        {t("history.title")}
        <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="border-t border-border p-4 text-sm">
        {loading && <p className="text-muted-foreground"><LoadingLabel label={t("loading")} /></p>}
        {failed && !loading && (
          <p className="flex flex-wrap items-center gap-3 text-destructive">
            {t("history.failed")}
            <button
              type="button"
              onClick={onRetry}
              className="rounded-md border border-border bg-background px-3 py-1.5 text-foreground transition-colors hover:bg-accent"
            >
              {t("retry")}
            </button>
          </p>
        )}
        {!loading && !failed && entries != null && (
          <ol className="flex flex-col gap-3">
            {entries.map((e) => (
              <li
                key={e.task_id}
                className={[
                  "flex flex-col gap-1 rounded-md border p-3",
                  e.task_id === currentId ? "border-primary" : "border-border",
                ].join(" ")}
              >
                <p dir="auto" className="break-words font-medium text-foreground">
                  {e.title}
                  <span className="ms-2 text-xs font-normal text-muted-foreground">{t(`kind.${e.kind}`)}</span>
                  {e.task_id === currentId && <span className="ms-2 text-xs font-normal text-primary">{t("history.thisOne")}</span>}
                </p>
                <p dir="auto" className="break-words text-xs text-muted-foreground">
                  {t("history.who")}: {person(e.decided_by ?? e.assignee, t(e.assignee_hidden ? "notShown" : "forRole"))}
                </p>
                {e.on_behalf_of && (
                  <p dir="auto" className="break-words text-xs text-muted-foreground">
                    {t("onBehalfOf", { name: person(e.on_behalf_of, "") })}
                  </p>
                )}
                <p className="text-xs text-foreground">
                  {e.outcome ? (
                    <span className={e.outcome === "rejected" ? "font-medium text-destructive" : "font-medium"}>
                      {outcomeLabel(e.outcome, e.kind)}
                      {e.decided_at && <span className="font-normal text-muted-foreground"> · {when(e.decided_at)}</span>}
                    </span>
                  ) : e.status === "open" ? (
                    <span className="inline-flex flex-wrap gap-x-2">
                      <span>{t(e.kind === "form" ? "history.waitingForm" : "history.waiting")}</span>
                      <Deadline task={e} />
                    </span>
                  ) : (
                    <span className="text-muted-foreground">{t(`history.status.${e.status}`)}</span>
                  )}
                </p>
                {e.comment && (
                  <p dir="auto" className="whitespace-pre-line break-words rounded bg-muted px-2 py-1 text-foreground">
                    {e.comment}
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}
