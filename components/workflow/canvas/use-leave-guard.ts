"use client";

import { useEffect, useEffectEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { showConfirmToast } from "@/utils/toaster/toaster";

/**
 * Asks before a link of the app leaves edits that aren't saved, the way the
 * exam page stops them; `onDiscard` is told when they are let go. Closing the
 * tab is useBuilderHistory's to ask about, and on every other way out
 * useWorkflowDraft sends them.
 */
export function useLeaveGuard(unsaved: boolean, onDiscard: () => void) {
  const t = useTranslations("workflowCanvas.leave");
  const router = useRouter();
  const discard = useEffectEvent(onDiscard);
  useEffect(() => {
    if (!unsaved) return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a");
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      // elsewhere the browser itself asks
      if (to.origin !== window.location.origin || to.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      showConfirmToast({
        title: t("title"),
        message: t("body"),
        confirmText: t("leave"),
        cancelText: t("stay"),
        onConfirm: () => {
          discard();
          router.push(to.pathname + to.search + to.hash);
        },
      });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [unsaved, router, t]);
}
