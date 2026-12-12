"use client";

// A persistent banner for the signed-in organisation's subscription: staff of
// an expired organisation are told it is read-only; its admins are warned for
// the last 14 days. Platform admins never see it (nothing blocks them).

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AlertTriangle, Lock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import type { SubscriptionStatus } from "@/dto/subscription/subscription";
import { formatLocale } from "@/i18n/dynamic";
import { AuthService } from "@/services/auth/auth";

import { SUBSCRIPTION_EXPIRED_EVENT } from "./announce";

const authService = new AuthService();

// the admins' warning starts this many days before the last day
export const WARN_DAYS = 14;
// pages with no signed-in staff chrome
const QUIET_PAGES = ["/login", "/sso", "/public", "/kiosk"];

/** "18 December 2026" for an ISO day. The day is read as UTC, so no time zone shifts it. */
export function formatDay(iso: string, locale: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(formatLocale(locale), {
    timeZone: "UTC",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export type BannerKind = "expired" | "ending" | null;

/** Which banner (if any) this status earns the person. */
export function bannerFor(status: SubscriptionStatus | null, isOrgAdmin: boolean): BannerKind {
  if (!status || !status.end) return null;
  if (status.expired) return "expired";
  if (isOrgAdmin && status.days_left !== null && status.days_left <= WARN_DAYS) return "ending";
  return null;
}

export function SubscriptionBanner() {
  const t = useTranslations("organisation.subscription");
  const locale = useLocale();
  const pathname = usePathname();
  const { user, isAdmin, loading } = useAuth();
  const [status, setStatus] = useState<SubscriptionStatus | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const signedIn = !loading && !!user?.id && !user.is_platform_admin && !QUIET_PAGES.some((p) => pathname.startsWith(p));

  const load = useCallback(() => {
    authService
      .session()
      .then((res) => setStatus(res.user.subscription ?? null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    load();
    // a write was refused, or the person came back to the tab (the day may have turned)
    window.addEventListener(SUBSCRIPTION_EXPIRED_EVENT, load);
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(SUBSCRIPTION_EXPIRED_EVENT, load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [signedIn, user?.id, load]);

  const kind = signedIn ? bannerFor(status, !!(user?.is_admin || isAdmin)) : null;

  // the bar is fixed to the top: make room for it, and tell the sidebar
  useEffect(() => {
    const el = ref.current;
    if (!kind || !el) return;
    const root = document.documentElement;
    const apply = () => {
      root.style.setProperty("--subscription-banner-h", `${el.offsetHeight}px`);
      document.body.style.paddingTop = `${el.offsetHeight}px`;
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--subscription-banner-h");
      document.body.style.paddingTop = "";
    };
  }, [kind]);

  if (!kind || !status?.end) return null;
  const date = formatDay(status.end, locale);
  const expired = kind === "expired";
  const days = status.days_left ?? 0;

  return (
    <div
      ref={ref}
      role={expired ? "alert" : "status"}
      data-testid={expired ? "subscription-expired-banner" : "subscription-ending-banner"}
      className={`fixed inset-x-0 top-0 z-50 flex items-start gap-3 px-4 py-2 text-sm print:hidden ${
        expired ? "bg-destructive text-destructive-foreground" : "bg-warning text-warning-foreground"
      }`}
    >
      {expired ? <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
      <p className="min-w-0 break-words">
        <span className="font-semibold">{expired ? t("expiredTitle") : t("endingTitle")}</span>{" "}
        {expired ? t("expiredBody", { date }) : days === 0 ? t("endingToday", { date }) : t("endingBody", { date, days })}
      </p>
    </div>
  );
}
