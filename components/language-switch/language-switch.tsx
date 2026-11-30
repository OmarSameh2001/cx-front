"use client";
import { Languages } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { useAuth } from "@/app/_providers/auth-provider";
import { LOCALES, type Locale } from "@/i18n/locales";
import { applyLocale } from "@/i18n/client";
import { AuthService } from "@/services/auth/auth";

const authService = new AuthService();

// Picks the app's language. The choice is kept in a cookie (so the next
// page renders in it) and, when signed in, on the account (so emails and
// notifications use it too).
//
// onChoose: the page handles the choice itself and nothing is kept.
export function LanguageSwitch({
  compact = false,
  onChoose,
}: {
  compact?: boolean;
  onChoose?: (locale: Locale) => void;
}) {
  const t = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const { user } = useAuth();
  const [pending, startTransition] = useTransition();

  function choose(next: Locale) {
    if (next === locale) return;
    if (onChoose) return onChoose(next);
    applyLocale(next);
    if (user?.id) authService.savePreferences(next).catch(() => undefined);
    startTransition(() => router.refresh());
  }

  return (
    <label className="mt-3 flex items-center gap-2 text-xs text-muted-foreground" title={t("language")}>
      <Languages className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className={compact ? "sr-only" : "sr-only sm:not-sr-only"}>{t("language")}</span>
      <select
        aria-label={t("language")}
        value={locale}
        disabled={pending}
        onChange={(e) => choose(e.target.value as Locale)}
        className={`rounded-md border border-border bg-background px-1 py-1 text-xs text-foreground ${
          // on a page of its own it has room for a finger; the sidebar doesn't
          compact ? "pointer-coarse:min-h-11 pointer-coarse:text-base" : ""
        }`}
      >
        {LOCALES.map((l) => (
          <option key={l.code} value={l.code} lang={l.code}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  );
}
