"use client";

import { useTranslations } from "next-intl";

import type { TaskRead } from "@/dto/workflow/task";

/**
 * Under the comment of an approval: who will read it (B2). Without a
 * requester the response is anonymous or a customer's, and nobody is told.
 */
export function CommentReaders({ task, id }: { task: Pick<TaskRead, "requester" | "returns_on_reject">; id?: string }) {
  const t = useTranslations("tasks.commentReaders");
  return (
    <p id={id} className="text-xs text-muted-foreground">
      {task.requester == null ? t("noSender") : t(task.returns_on_reject ? "return" : "reject")}
    </p>
  );
}
