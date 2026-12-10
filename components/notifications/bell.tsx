"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, CheckCheck } from "lucide-react";
import { NotificationService } from "@/services/notification/notification";
import type { NotificationItem } from "@/dto/notification/notification";
import { showErrorToast } from "@/utils/toaster/toaster";
import { useTranslations } from "next-intl";
import { formatLocale } from "@/i18n/dynamic";
import { LoadingLabel } from "@/components/loading/loading-label";

const notificationService = new NotificationService();
// the unread count is a cheap indexed query; once a minute per open tab
const POLL_MS = 60_000;

// The bell and the notifications page each know the unread count; whichever
// changes it tells the other, so they never disagree until the next poll.
const UNREAD_EVENT = "cx:notifications-unread";

export function announceUnread(unread: number) {
  window.dispatchEvent(new CustomEvent<number>(UNREAD_EVENT, { detail: unread }));
}

export function useUnreadAnnouncements(onChange: (unread: number) => void) {
  useEffect(() => {
    const listener = (e: Event) => onChange((e as CustomEvent<number>).detail);
    window.addEventListener(UNREAD_EVENT, listener);
    return () => window.removeEventListener(UNREAD_EVENT, listener);
  }, [onChange]);
}

// "5 min ago"; `t` is useTranslations("notifications")
export function timeAgo(iso: string, t: ReturnType<typeof useTranslations<"notifications">>): string {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return t("justNow");
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("minutesAgo", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("hoursAgo", { count: hours });
  const days = Math.round(hours / 24);
  if (days < 7) return t("daysAgo", { count: days });
  // the page's language (set on <html> by the layout)
  const locale = typeof document !== "undefined" ? document.documentElement.lang : "en";
  return new Date(iso).toLocaleDateString(formatLocale(locale));
}

export function NotificationBell() {
  const t = useTranslations("notifications");
  const router = useRouter();
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useUnreadAnnouncements(setUnread);

  const poll = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    notificationService
      .unreadCount()
      .then((r) => announceUnread(r.unread))
      .catch(() => {
        // signed out or offline: the next poll tries again
      });
  }, []);

  useEffect(() => {
    poll();
    const timer = setInterval(poll, POLL_MS);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [poll]);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (panel.current && !panel.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (!next) return;
    setLoading(true);
    try {
      const page = await notificationService.list({ limit: 8 });
      setItems(page.items);
      announceUnread(page.unread);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
    } finally {
      setLoading(false);
    }
  }

  async function openItem(item: NotificationItem) {
    if (!item.read_at) {
      try {
        const r = await notificationService.markRead(item.id);
        announceUnread(r.unread);
        setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, read_at: new Date().toISOString() } : n)));
      } catch {
        // still open the link
      }
    }
    if (item.link) {
      setOpen(false);
      router.push(item.link);
    }
  }

  async function markAll() {
    try {
      await notificationService.markAllRead();
      announceUnread(0);
      const now = new Date().toISOString();
      setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? now })));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("markFailed"));
    }
  }

  return (
    <div className="relative" ref={panel}>
      <button
        onClick={toggle}
        className="relative inline-flex items-center gap-2 rounded-lg px-2 py-2 text-sm font-medium text-foreground hover:bg-accent"
        aria-expanded={open}
        data-testid="notification-bell"
      >
        <Bell aria-hidden="true" />
        {/* named by one text that starts with what is shown (WCAG 2.5.3): two
            spans side by side were read with a stray space before the comma */}
        <span aria-hidden="true" className="hidden sm:inline">{t("title")}</span>
        <span className="sr-only">{unread > 0 ? t("bellUnread", { count: unread }) : t("title")}</span>
        {unread > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 start-6 min-w-5 rounded-full bg-destructive px-1.5 text-center text-[11px] font-semibold leading-5 text-destructive-foreground"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          className="fixed start-2 end-2 top-16 z-50 sm:absolute sm:start-0 sm:end-auto sm:top-full sm:mt-2 sm:w-96 rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
          role="dialog"
          aria-label={t("title")}
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <span className="font-semibold">{t("title")}</span>
            {unread > 0 && (
              <button onClick={markAll} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                <CheckCheck size={14} /> {t("markAllRead")}
              </button>
            )}
          </div>
          <ul className="max-h-[60vh] overflow-y-auto">
            {loading && items.length === 0 && <li className="p-4 text-sm text-muted-foreground"><LoadingLabel label={t("loading")} /></li>}
            {!loading && items.length === 0 && (
              <li className="p-4 text-sm text-muted-foreground">{t("none")}</li>
            )}
            {items.map((item) => (
              <li key={item.id} className="border-b border-border last:border-b-0">
                <button
                  onClick={() => openItem(item)}
                  className={`flex w-full gap-3 px-4 py-3 text-start hover:bg-accent ${item.read_at ? "" : "bg-primary/5"}`}
                >
                  <span className={`mt-1.5 size-2 shrink-0 rounded-full ${item.read_at ? "bg-transparent" : "bg-primary"}`} />
                  <span className="min-w-0 flex-1">
                    <span className={`block text-sm ${item.read_at ? "text-foreground" : "font-semibold text-foreground"}`}>
                      {item.title}
                    </span>
                    {item.body && <span className="block text-xs text-muted-foreground line-clamp-2">{item.body}</span>}
                    <span className="block text-[11px] text-muted-foreground mt-1">{timeAgo(item.created_at, t)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="border-t border-border px-4 py-2 text-center">
            <Link href="/notifications" onClick={() => setOpen(false)} className="text-sm text-primary hover:underline">
              {t("seeAll")}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
