"use client";

import { AlertTriangle, PauseCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { formatLocale } from "@/i18n/dynamic";
import { formatDateTime } from "@/utils/helper/dates";
import type { TaskKind, TaskOutcome, TaskRef, TaskSummary } from "@/dto/workflow/task";

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000], ["month", 2_592_000], ["day", 86_400], ["hour", 3_600], ["minute", 60],
];

/** "3 hours ago", "in 2 days": in the reader's language. */
export function useRelative() {
  const locale = useLocale();
  return (iso: string | null): string => {
    if (!iso) return "";
    const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
    const rtf = new Intl.RelativeTimeFormat(formatLocale(locale), { numeric: "auto" });
    const [unit, size] = UNITS.find(([, s]) => Math.abs(seconds) >= s) ?? ["minute", 60];
    return rtf.format(Math.trunc(seconds / size), unit);
  };
}

export function useWhen() {
  const locale = useLocale();
  return (iso: string | null) => (iso ? formatDateTime(iso, locale) : "");
}

/** A person by name, or what to say when there is none. */
export function usePerson() {
  const t = useTranslations("tasks");
  return (ref: TaskRef | null, none: string) => (ref == null ? none : (ref.name ?? t("deleted")));
}

export function useOutcomeLabel() {
  const t = useTranslations("tasks.outcome");
  // a form step isn't marked as done: its form was filled in
  return (outcome: TaskOutcome, kind: TaskKind) => t(kind === "form" && outcome === "done" ? "answered" : outcome);
}

/** The deadline in words; overdue says so in text, not only in colour. */
export function Deadline({ task }: {
  task: Pick<TaskSummary, "opened_at" | "due_at" | "overdue_at" | "status"> & { paused?: boolean };
}) {
  const t = useTranslations("tasks");
  const relative = useRelative();
  const when = useWhen();
  if (task.status === "done" || task.status === "cancelled") return null;
  // no date: it moves when the clock is resumed
  if (task.paused) {
    return (
      <span className="inline-flex items-center gap-1 font-medium">
        <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" />
        {t("paused")}
      </span>
    );
  }
  if (task.overdue_at) {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-destructive" title={when(task.due_at)}>
        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
        {t("overdue", { when: relative(task.due_at) })}
      </span>
    );
  }
  // an open task without the time it opened: its times aren't told, so neither is that it has no deadline
  if (!task.due_at) return task.opened_at ? <span>{t("noDeadline")}</span> : null;
  return <span title={when(task.due_at)}>{t("due", { when: relative(task.due_at) })}</span>;
}
