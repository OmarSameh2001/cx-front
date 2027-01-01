"use client";

import { Ban, CircleCheck, Hourglass, Play, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import type { RunStatus } from "@/dto/workflow/instance";

const ICONS = { running: Play, waiting: Hourglass, completed: CircleCheck, failed: TriangleAlert, cancelled: Ban } as const;

const TONES: Record<RunStatus, string> = {
  running: "border-primary/40 bg-primary/10 text-primary",
  waiting: "border-border bg-muted text-foreground",
  completed: "border-primary/40 bg-primary/10 text-primary",
  failed: "border-destructive/40 bg-destructive/10 text-destructive",
  cancelled: "border-border bg-background text-muted-foreground",
};

/** The status as an icon and a word, so colour alone never tells it. */
export function RunStatusBadge({ status }: { status: RunStatus }) {
  const t = useTranslations("workflows.runs.status");
  const Icon = ICONS[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${TONES[status]}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {t(status)}
    </span>
  );
}
