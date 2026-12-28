"use client";

import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";

/** The unfinished workflow tasks only this employee can do, before a change takes them away. */
export interface OpenTasks { count: number; name: string; deactivated: boolean }

export function useOpenTasksText() {
  const t = useTranslations("employees.openTasks");
  return ({ count, name, deactivated }: OpenTasks) =>
    `${t("count", { count, name })} ${t(deactivated ? "deactivate" : "move")}`;
}

/** The same as the question asks, with the way to the tasks for those who may see them all. */
export function OpenTasksNotice({ tasks }: { tasks: OpenTasks }) {
  const t = useTranslations("employees.openTasks");
  const text = useOpenTasksText();
  const { isAdmin, permissions } = useAuth();
  return (
    <div role="note" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-1">
        <p>{text(tasks)}</p>
        {(isAdmin || !!permissions["workflows:read"]) && (
          // a new tab: what is changed here isn't saved yet
          <Link href="/tasks?scope=all" target="_blank" className="font-medium text-primary hover:underline">{t("link")}</Link>
        )}
      </div>
    </div>
  );
}
