"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { useLeaveGuard } from "@/components/workflow/canvas/use-leave-guard";
import { showConfirmToast } from "@/utils/toaster/toaster";

/**
 * Asks before edits that aren't saved are lost: by a link of the app, by
 * closing the tab, or by the browser's Back. Nothing is saved by itself here,
 * people may be looking at the dashboard.
 */
export function useUnsavedGuard(unsaved: boolean) {
  const t = useTranslations("workflowCanvas.leave");
  // left on purpose: Back isn't stopped again on the way out
  const leaving = useRef(false);
  useLeaveGuard(unsaved, () => {
    leaving.current = true;
  });

  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // Back can't be refused, so it is given a step to take on this page
  const extra = useRef(false);
  // the address now, filters included. After a Back the browser shows the one
  // from before the step was added
  const address = useRef<string | null>(null);
  const pathname = usePathname();
  const query = useSearchParams().toString();
  useEffect(() => {
    // a moment later: on a Back, Next.js goes to the older address before onBack
    // is told, which still has to read this one
    const timer = setTimeout(() => {
      address.current = query ? `${pathname}?${query}` : pathname;
    }, 0);
    return () => clearTimeout(timer);
  }, [pathname, query]);
  const addStep = (to = window.location.href) => {
    window.history.pushState(null, "", to);
    extra.current = true;
  };
  const onBack = useEffectEvent(() => {
    if (!extra.current || leaving.current) return;
    extra.current = false;
    // the step has done its work: go where Back was meant to
    if (!unsaved) return window.history.back();
    // once Next.js has dealt with this Back, or it puts the older address on the new step
    const now = address.current ?? undefined;
    setTimeout(() => addStep(now), 0);
    showConfirmToast({
      title: t("title"),
      message: t("body"),
      confirmText: t("leave"),
      cancelText: t("stay"),
      onConfirm: () => {
        leaving.current = true;
        window.history.go(-2);
      },
    });
  });
  const guardBack = useEffectEvent(() => {
    if (!extra.current) addStep();
  });
  useEffect(() => {
    if (unsaved) guardBack();
  }, [unsaved]);
  useEffect(() => {
    const listen = () => onBack();
    window.addEventListener("popstate", listen);
    return () => window.removeEventListener("popstate", listen);
  }, []);
}
