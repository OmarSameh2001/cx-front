"use client";

import { AlertTriangle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { formatLocale } from "@/i18n/dynamic";
import { formatDateTime } from "@/utils/helper/dates";
import type { TaskOutcome, TaskRef, TaskSummary } from "@/dto/workflow/task";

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
  return (outcome: TaskOutcome) => t(outcome);
}

/** The deadline in words; overdue says so in text, not only in colour. */
export function Deadline({ task }: { task: Pick<TaskSummary, "due_at" | "overdue_at" | "status"> }) {
  const t = useTranslations("tasks");
  const relative = useRelative();
  const when = useWhen();
  if (task.status === "done" || task.status === "cancelled") return null;
  if (task.overdue_at) {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-destructive" title={when(task.due_at)}>
        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
        {t("overdue", { when: relative(task.due_at) })}
      </span>
    );
  }
  if (!task.due_at) return <span>{t("noDeadline")}</span>;
  return <span title={when(task.due_at)}>{t("due", { when: relative(task.due_at) })}</span>;
}
