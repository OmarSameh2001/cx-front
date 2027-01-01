"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { TaskKind, TaskRef, TaskWhy } from "@/dto/workflow/task";
import { useWhen } from "./task-text";

// Plain sentences from what the API says: nothing is worked out here, and
// nothing is added about who sent a response the API gave no sender for.
export function TaskWhyPanel({ why, kind }: { why: TaskWhy; kind: TaskKind }) {
  const t = useTranslations("tasks.why");
  const tt = useTranslations("tasks");
  const when = useWhen();
  const name = (ref: TaskRef | null, fallback: string) => (ref == null ? fallback : (ref.name ?? tt("deleted")));
  const unit = name(why.unit, t("aUnit"));
  const role = name(why.role, t("aRole"));

  let rule: string;
  switch (why.rule) {
    case "manager":
      rule = t("manager", { levels: why.levels ?? 1, of: why.of ?? "requester" });
      break;
    case "unit_head":
      rule = t("unitHead", { unit });
      break;
    case "role":
      rule = t("role", { role, unit });
      break;
    case "employee":
      rule = t("employee");
      break;
    case "requester":
      rule = t(kind === "form" ? "requesterForm" : "requester");
      break;
    default:
      rule = t("unknown");
  }

  return (
    <details className="group rounded-lg border border-border bg-card text-card-foreground shadow-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg p-4 text-sm font-semibold text-foreground transition-colors hover:bg-accent">
        {t("title")}
        <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="flex flex-col gap-3 border-t border-border p-4 text-sm text-foreground">
        <p dir="auto" className="break-words">{rule}</p>
        {why.path.length > 0 && (
          <p dir="auto" className="break-words">
            {t("path")}: {why.path.map((p) => name(p, tt("deleted"))).join(" › ")}
          </p>
        )}
        {why.conditions.length > 0 && (
          <div>
            <p className="font-medium">{t("conditions")}</p>
            <ul className="mt-1 list-disc ps-5 text-muted-foreground">
              {why.conditions.map((c, i) => (
                <li key={`${c.node_id}-${i}`} dir="auto" className="break-words">
                  {c.branch == null
                    ? t("conditionDefault", { title: c.title || t("aCondition") })
                    : t("conditionBranch", { title: c.title || t("aCondition"), branch: c.branch })}
                </li>
              ))}
            </ul>
          </div>
        )}
        {why.reassigned.length > 0 && (
          <div>
            <p className="font-medium">{t("reassigned")}</p>
            <ul className="mt-1 list-disc ps-5 text-muted-foreground">
              {why.reassigned.map((m, i) => {
                const values = {
                  from: m.from_employee ? name(m.from_employee, tt("deleted")) : tt("forRole"),
                  to: name(m.to_employee, tt("deleted")),
                  by: name(m.by, tt("deleted")),
                  at: when(m.at),
                };
                return (
                  <li key={i} dir="auto" className="break-words">
                    {m.by == null ? t("reassignedAuto", values) : t("reassignedBy", values)}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}
