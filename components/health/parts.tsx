"use client";

import { CircleCheck, CircleHelp, CircleMinus, CircleX, Clock, TriangleAlert, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

// How one line of the health page is doing: always an icon and a word
export type Tone = "ok" | "warning" | "down" | "off" | "waiting" | "unknown";

const LOOK: Record<Tone, { icon: LucideIcon; className: string }> = {
  ok: { icon: CircleCheck, className: "text-primary" },
  warning: { icon: TriangleAlert, className: "text-destructive" },
  down: { icon: CircleX, className: "text-destructive" },
  off: { icon: CircleMinus, className: "text-muted-foreground" },
  waiting: { icon: Clock, className: "text-muted-foreground" },
  unknown: { icon: CircleHelp, className: "text-destructive" },
};

export function StatusIcon({ tone, className = "h-5 w-5" }: { tone: Tone; className?: string }) {
  const { icon: Icon, className: colour } = LOOK[tone];
  return <Icon className={`shrink-0 ${className} ${colour}`} aria-hidden="true" />;
}

export function StatusWord({ tone, word }: { tone: Tone; word: string }) {
  const quiet = tone === "off" || tone === "waiting";
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-sm">
      <StatusIcon tone={tone} className="h-4 w-4" />
      <span className={quiet ? "text-muted-foreground" : tone === "ok" ? "text-foreground" : "font-medium text-foreground"}>{word}</span>
    </span>
  );
}

/** What a problem means for customers, and what to do about it. */
export function Advice({ found, means, fix, code }: { found?: string | null; means: string; fix?: string; code?: string | null }) {
  const t = useTranslations("health");
  return (
    <div className="mt-2 flex flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground">
      {found && <p>{found}</p>}
      <p><span className="font-medium">{t("means")}: </span>{means}</p>
      {fix && <p><span className="font-medium">{t("fix")}: </span><span className="break-words">{fix}</span></p>}
      {code && <p className="text-xs text-muted-foreground">{t("code", { code })}</p>}
    </div>
  );
}

export function Panel({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-sm sm:p-5">
      <div>
        <h2 id={id} className="text-base font-semibold text-foreground">{title}</h2>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}
