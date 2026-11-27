"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCheck, Mail, MailOpen, Send } from "lucide-react";
import { useAuth } from "@/app/_providers/auth-provider";
import { announceUnread, timeAgo, useUnreadAnnouncements } from "@/components/notifications/bell";
import { NotificationService } from "@/services/notification/notification";
import { showErrorToast, showSuccessToast, showWarningToast } from "@/utils/toaster/toaster";
import type {
  ChannelInfo,
  ChannelResult,
  NotificationChannel,
  NotificationItem,
} from "@/dto/notification/notification";
import { useLocale, useTranslations } from "next-intl";
import { formatLocale, translated } from "@/i18n/dynamic";
import { LoadingLabel } from "@/components/loading/loading-label";

const notificationService = new NotificationService();
const PAGE_SIZE = 20;

export default function NotificationsPage() {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const { isAdmin, user } = useAuth();
  const canManage = isAdmin || !!user?.is_admin || !!user?.is_platform_admin;

  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  // the bell (and this page) announce every change to the count
  useUnreadAnnouncements(setUnread);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  // bumped to load the list again (e.g. after sending a test)
  const [reloadKey, setReloadKey] = useState(0);

  // State is only set when the page arrives; an answer for a filter that
  // changed meanwhile is dropped. Handlers that reload turn `loading` on.
  useEffect(() => {
    let stale = false;
    notificationService
      .list({ limit: PAGE_SIZE, unread_only: unreadOnly })
      .then((page) => {
        if (stale) return;
        setItems(page.items);
        announceUnread(page.unread);
        setNextBefore(page.next_before_id);
      })
      .catch((e) => {
        if (!stale) showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [unreadOnly, reloadKey, t]);

  function reload() {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }

  async function loadMore() {
    if (!nextBefore) return;
    setLoadingMore(true);
    try {
      const page = await notificationService.list({ limit: PAGE_SIZE, unread_only: unreadOnly, before_id: nextBefore });
      setItems((prev) => [...prev, ...page.items]);
      setNextBefore(page.next_before_id);
      announceUnread(page.unread);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("loadMoreFailed"));
    } finally {
      setLoadingMore(false);
    }
  }

  async function setRead(item: NotificationItem, read: boolean) {
    try {
      const r = read ? await notificationService.markRead(item.id) : await notificationService.markUnread(item.id);
      announceUnread(r.unread);
      setItems((prev) =>
        prev
          .map((n) => (n.id === item.id ? { ...n, read_at: read ? new Date().toISOString() : null } : n))
          .filter((n) => !(unreadOnly && read && n.id === item.id))
      );
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("updateFailed"));
    }
  }

  async function markAll() {
    try {
      const r = await notificationService.markAllRead();
      announceUnread(0);
      if (unreadOnly) setItems([]);
      else {
        const now = new Date().toISOString();
        setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? now })));
      }
      if (r.marked) showSuccessToast(t("markedRead", { count: r.marked }));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("markFailed"));
    }
  }

  return (
    <div className="flex-1 min-w-0 min-h-screen p-3 sm:p-6 space-y-6">
      <section className="rounded-xl border border-border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4">
          <div>
            <h1 className="text-xl font-semibold text-card-foreground">{t("title")}</h1>
            <p className="text-sm text-muted-foreground">{t("unreadCount", { count: unread })}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-border overflow-hidden text-sm">
              {[false, true].map((only) => (
                <button
                  key={String(only)}
                  onClick={() => {
                    if (only === unreadOnly) return;
                    setLoading(true);
                    setUnreadOnly(only);
                  }}
                  className={`px-3 py-1.5 ${unreadOnly === only ? "bg-primary text-primary-foreground" : "bg-background text-foreground hover:bg-accent"}`}
                >
                  {only ? t("unread") : t("all")}
                </button>
              ))}
            </div>
            <button
              onClick={markAll}
              disabled={unread === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              <CheckCheck size={16} /> {t("markAllRead")}
            </button>
          </div>
        </header>
        <ul>
          {loading && <li className="p-6 text-center text-sm text-muted-foreground"><LoadingLabel label={t("loading")} /></li>}
          {!loading && items.length === 0 && (
            <li className="p-6 text-center text-sm text-muted-foreground">
              {unreadOnly ? t("nothingUnread") : t("noneYet")}
            </li>
          )}
          {!loading &&
            items.map((item) => (
              <li
                key={item.id}
                className={`flex gap-3 border-b border-border px-4 py-3 last:border-b-0 ${item.read_at ? "" : "bg-primary/5"}`}
              >
                <span className={`mt-2 size-2 shrink-0 rounded-full ${item.read_at ? "bg-transparent" : "bg-primary"}`} />
                <div className="min-w-0 flex-1">
                  {item.link ? (
                    <Link
                      href={item.link}
                      onClick={() => !item.read_at && setRead(item, true)}
                      className={`text-sm hover:underline ${item.read_at ? "text-foreground" : "font-semibold text-foreground"}`}
                    >
                      {item.title}
                    </Link>
                  ) : (
                    <p className={`text-sm ${item.read_at ? "text-foreground" : "font-semibold text-foreground"}`}>{item.title}</p>
                  )}
                  {item.body && <p className="text-sm text-muted-foreground break-words">{item.body}</p>}
                  <p className="mt-1 text-xs text-muted-foreground" title={new Date(item.created_at).toLocaleString(formatLocale(locale))}>
                    {timeAgo(item.created_at, t)}
                  </p>
                </div>
                <button
                  onClick={() => setRead(item, !item.read_at)}
                  className="self-start rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  title={item.read_at ? t("markUnread") : t("markRead")}
                  aria-label={item.read_at ? t("markUnread") : t("markRead")}
                >
                  {item.read_at ? <Mail size={18} /> : <MailOpen size={18} />}
                </button>
              </li>
            ))}
        </ul>
        {nextBefore && !loading && (
          <div className="border-t border-border p-3 text-center">
            <button
              onClick={loadMore}
              disabled={loadingMore}
              className="rounded-md border border-border px-4 py-2 text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              {loadingMore ? t("loading") : t("loadOlder")}
            </button>
          </div>
        )}
      </section>

      {canManage && <ChannelsPanel onSent={reload} />}
    </div>
  );
}

function ChannelsPanel({ onSent }: { onSent: () => void }) {
  const t = useTranslations("notifications.channels");
  const channelName = (c: NotificationChannel) => t(`names.${c}`);
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [chosen, setChosen] = useState<Set<NotificationChannel>>(new Set(["in_app"]));
  const [results, setResults] = useState<ChannelResult[]>([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    notificationService
      .channels()
      .then((r) => setChannels(r.channels))
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [t]);

  function toggle(channel: NotificationChannel) {
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(channel)) next.delete(channel);
      else next.add(channel);
      return next;
    });
  }

  async function sendTest() {
    if (chosen.size === 0) {
      showWarningToast(t("pickOne"));
      return;
    }
    setSending(true);
    try {
      const r = await notificationService.sendTest([...chosen]);
      setResults(r.results);
      const failed = r.results.filter((x) => x.status === "failed");
      if (failed.length) showErrorToast(t("failed", { channels: failed.map((f) => channelName(f.channel)).join(", ") }));
      else showSuccessToast(t("sent"));
      onSent();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("sendFailed"));
    } finally {
      setSending(false);
    }
  }

  const resultFor = (c: NotificationChannel) => results.find((r) => r.channel === c);

  return (
    <section className="rounded-xl border border-border bg-card">
      <header className="border-b border-border px-4 py-4">
        <h2 className="text-lg font-semibold text-card-foreground">{t("title")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("subtitle")}
        </p>
      </header>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-muted text-xs uppercase text-muted-foreground">
            <tr>
              <th className="p-2 w-10" />
              <th className="p-2 text-start">{t("channel")}</th>
              <th className="p-2 text-start">{t("status")}</th>
              <th className="p-2 text-start">{t("providers")}</th>
              <th className="p-2 text-start">{t("lastTest")}</th>
            </tr>
          </thead>
          <tbody>
            {channels.map((c) => {
              const result = resultFor(c.channel);
              return (
                <tr key={c.channel} className="border-t border-border">
                  <td className="p-2 text-center">
                    <input
                      type="checkbox"
                      checked={chosen.has(c.channel)}
                      disabled={!c.enabled}
                      onChange={() => toggle(c.channel)}
                      aria-label={t("test", { channel: channelName(c.channel) })}
                      className="accent-primary"
                    />
                  </td>
                  <td className="p-2 font-medium text-foreground">{channelName(c.channel)}</td>
                  <td className="p-2">
                    <span
                      className={`rounded border px-2 py-0.5 text-xs ${c.enabled ? "border-success/50 bg-success/10 text-foreground" : "border-border bg-muted text-muted-foreground"}`}
                    >
                      {c.enabled ? t("on") : t("off")}
                    </span>
                  </td>
                  <td className="p-2 text-muted-foreground">
                    {c.channel === "in_app" ? t("builtIn") : c.providers.length ? <span dir="ltr">{c.providers.join(" → ")}</span> : t("available", { providers: c.available.join(", ") })}
                  </td>
                  <td className="p-2">
                    {result && (
                      <span className={result.status === "failed" ? "text-destructive" : "text-foreground"}>
                        {translated(t, `results.${result.status}`, result.status)}
                        {result.provider ? ` ${t("via", { provider: result.provider })}` : ""}
                        {result.detail ? ` — ${result.detail}` : ""}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="border-t border-border p-3 flex justify-end">
        <button
          onClick={sendTest}
          disabled={sending}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          <Send size={16} className="rtl:-scale-x-100" /> {sending ? t("sending") : t("send")}
        </button>
      </div>
    </section>
  );
}
