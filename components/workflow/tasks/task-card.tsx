"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useAuth } from "@/app/_providers/auth-provider";
import type { TaskSummary } from "@/dto/workflow/task";
import { Deadline, useOutcomeLabel, usePerson, useRelative, useWhen } from "./task-text";

/** The text under a task's title: who sent it, since when, for whom. */
export function useSenderText() {
  const t = useTranslations("tasks");
  const person = usePerson();
  return (task: Pick<TaskSummary, "requester">) => person(task.requester, t("senderUnknown"));
}

export function TaskCard({ task, showAssignee }: { task: TaskSummary; showAssignee: boolean }) {
  const t = useTranslations("tasks");
  const { user } = useAuth();
  const sender = useSenderText();
  const person = usePerson();
  const relative = useRelative();
  const when = useWhen();
  const outcomeLabel = useOutcomeLabel();
  const done = task.status === "done";
  const forWhom =
    task.assignee == null ? t(task.assignee_hidden ? "notShown" : "forRole") : task.assignee.id === user?.id ? t("forMe") : person(task.assignee, "");

  return (
    <li>
      <Link
        href={`/tasks/${task.id}`}
        className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-sm transition-colors hover:bg-accent"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 dir="auto" className="min-w-0 break-words text-base font-semibold text-foreground">{task.title}</h2>
          <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {t(`kind.${task.kind}`)}
          </span>
        </div>
        <p dir="auto" className="break-words text-sm text-muted-foreground">
          {[task.workflow_name, task.form_name].filter(Boolean).join(" · ")}
        </p>
        {task.on_behalf_of && (
          <p dir="auto" className="break-words text-xs font-medium text-foreground">
            {t("onBehalfOf", { name: person(task.on_behalf_of, "") })}
          </p>
        )}
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
          <div className="flex gap-1"><dt>{t("from")}:</dt><dd dir="auto" className="text-foreground">{sender(task)}</dd></div>
          {task.opened_at && (
            <div className="flex gap-1">
              <dt>{t("since")}:</dt><dd className="text-foreground" title={when(task.opened_at)}>{relative(task.opened_at)}</dd>
            </div>
          )}
          {showAssignee && (
            <div className="flex gap-1"><dt>{t("assignedTo")}:</dt><dd dir="auto" className="text-foreground">{forWhom}</dd></div>
          )}
          {done && task.outcome && (
            <div className="flex gap-1">
              <dt>{t("outcomeLabel")}:</dt>
              <dd className={task.outcome === "rejected" ? "font-medium text-destructive" : "font-medium text-foreground"}>
                {outcomeLabel(task.outcome, task.kind)}
                {task.decided_at && <span className="font-normal text-muted-foreground" title={when(task.decided_at)}> · {relative(task.decided_at)}</span>}
              </dd>
            </div>
          )}
        </dl>
        {!done && <p className="text-xs text-foreground"><Deadline task={task} /></p>}
      </Link>
    </li>
  );
}
