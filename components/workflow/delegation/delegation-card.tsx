"use client";

import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { usePerson, useWhen } from "@/components/workflow/tasks/task-text";
import type { Delegation } from "@/dto/workflow/delegation";

export function DelegationCard({
  delegation: d, userId, ending, disabled, onEnd,
}: {
  delegation: Delegation;
  userId: number;
  ending: boolean;
  disabled: boolean;
  onEnd: () => void;
}) {
  const t = useTranslations("tasks.delegation");
  const tt = useTranslations("tasks");
  const person = usePerson();
  const when = useWhen();
  const name = (ref: Delegation["employee"]) => (ref.id === userId ? tt("forMe") : person(ref, ""));
  // each name keeps its own direction inside the sentence
  const n = (chunks: React.ReactNode) => <bdi>{chunks}</bdi>;
  const row = (label: string, value: string) => (
    <div className="flex gap-1">
      <dt className="shrink-0">{label}:</dt><dd dir="auto" className="min-w-0 break-words text-foreground">{value}</dd>
    </div>
  );

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 break-words text-sm font-semibold text-foreground">
          {d.employee.id === userId
            ? t.rich("given", { n, name: person(d.delegate, "") })
            : d.delegate.id === userId
              ? t.rich("received", { n, name: person(d.employee, "") })
              : t.rich("between", { n, from: person(d.employee, ""), to: person(d.delegate, "") })}
        </h3>
        <span
          className={[
            "shrink-0 rounded-full border px-2 py-0.5 text-xs",
            d.status === "active" ? "border-primary bg-primary/10 text-foreground" : "border-border bg-muted text-muted-foreground",
          ].join(" ")}
        >
          {t(`status.${d.status}`)}
        </span>
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
        {row(t("whose"), name(d.employee))}
        {row(t("to"), name(d.delegate))}
        {row(t("startsAt"), when(d.starts_at))}
        {row(t("endsAt"), when(d.ends_at))}
        {d.ended_at && row(t("endedAt"), when(d.ended_at))}
        {d.created_by && d.created_by.id !== d.employee.id && row(t("setBy"), name(d.created_by))}
      </dl>
      <p dir="auto" className="break-words text-xs text-muted-foreground">
        {t("workflows")}:{" "}
        <span className="text-foreground">
          {d.workflows == null ? t("allWorkflows") : d.workflows.map((w) => person(w, "")).join(t("separator"))}
        </span>
      </p>
      {d.can_end && d.status !== "ended" && (
        <button
          type="button"
          onClick={onEnd}
          disabled={disabled}
          aria-busy={ending}
          className="inline-flex items-center justify-center gap-2 self-start rounded-md border border-destructive px-4 py-2 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
        >
          {ending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {t("end.button")}
        </button>
      )}
    </li>
  );
}
