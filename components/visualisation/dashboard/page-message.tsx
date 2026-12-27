"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "next-intl";

import { button } from "@/components/workflow/canvas/styles";

/** The way back to the list, above a dashboard. */
export function BackToList() {
  const t = useTranslations("visualisation.dashboard");
  return (
    <Link href="/visualisation" className="inline-flex items-center gap-2 self-start text-sm text-muted-foreground hover:text-foreground print:hidden">
      <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
      {t("back")}
    </Link>
  );
}

/** A full page saying why there is nothing to see, and the way back. */
export function PageMessage({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  const t = useTranslations("visualisation.dashboard");
  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col items-center justify-center gap-4 bg-background px-4 text-center">
      <h1 className="text-xl font-semibold text-foreground">{title}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{body}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Link href="/visualisation" className={button}>
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          {t("back")}
        </Link>
        {children}
      </div>
    </div>
  );
}
