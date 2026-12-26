"use client";

import { Archive, CircleCheck, PencilLine } from "lucide-react";
import { useTranslations } from "next-intl";

import type { WorkflowStatus } from "@/dto/workflow/workflow";

const ICONS = { draft: PencilLine, live: CircleCheck, retired: Archive } as const;

const TONES: Record<WorkflowStatus, string> = {
  draft: "border-border bg-muted text-muted-foreground",
  live: "border-primary/40 bg-primary/10 text-primary",
  retired: "border-border bg-background text-muted-foreground line-through decoration-1",
};

/** The status as an icon and a word, so colour alone never tells it. */
export function StatusBadge({ status }: { status: WorkflowStatus }) {
  const t = useTranslations("workflows.status");
  const Icon = ICONS[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${TONES[status]}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {t(status)}
    </span>
  );
}
