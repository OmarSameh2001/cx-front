"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import type { EndingRead } from "@/dto/submission/submission";

const REDIRECT_SECONDS = 5;

// Only http(s) addresses leave the page; the API checks this too.
function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * What the respondent sees after submitting (T2.2.2): the form's ending for
 * their outcome, or the default thanks. An ending with a link sends them on
 * after a few seconds, and they can go at once.
 */
export default function EndingScreen({
  ending,
  fallbackTitle,
  fallbackBody,
  children,
}: {
  ending?: EndingRead | null;
  fallbackTitle: string;
  fallbackBody: string;
  children?: ReactNode;
}) {
  const t = useTranslations("publicForm");
  // another form of the same organisation, by its public link (T2.11.6)
  const redirect = ending?.next_form_token
    ? `/public/form/${encodeURIComponent(ending.next_form_token)}`
    : safeUrl(ending?.redirect_url);
  const [left, setLeft] = useState(REDIRECT_SECONDS);

  useEffect(() => {
    if (!redirect) return;
    const id = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    const go = setTimeout(() => window.location.assign(redirect), REDIRECT_SECONDS * 1000);
    return () => {
      clearInterval(id);
      clearTimeout(go);
    };
  }, [redirect]);

  const title = ending?.title ?? fallbackTitle;
  const body = ending ? ending.message : fallbackBody;
  // the author's words run their own way; ours run the page's
  const dir = ending ? "auto" : undefined;

  return (
    <div className="flex-1 min-w-0 min-h-screen bg-muted/40 flex items-center justify-center px-4">
      <div className="max-w-md w-full rounded-lg bg-card text-card-foreground border border-border p-10 text-center flex flex-col items-center gap-3">
        <CheckCircle2 className="h-10 w-10 text-primary" />
        <h1 dir={dir} className="text-lg font-semibold text-foreground break-words">{title}</h1>
        {body && <p dir={dir} className="text-sm text-muted-foreground whitespace-pre-line break-words">{body}</p>}
        {redirect && (
          <a
            href={redirect}
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-4 py-2 pointer-coarse:min-h-11 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90"
          >
            <ExternalLink className="h-4 w-4" />
            {t("continueIn", { seconds: left })}
          </a>
        )}
        {children}
      </div>
    </div>
  );
}
