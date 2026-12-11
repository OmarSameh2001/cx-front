"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronDown, Copy, Loader2, Mail, Trash2, UserStar } from "lucide-react";

import type { FormRead } from "@/dto/form/form";
import type { CustomerAssignment, CustomerSummary } from "@/dto/customer/customer";
import { CustomerService, inviteLink } from "@/services/customer/customer";
import { usePublicOrigin } from "@/utils/form/use-public-origin";
import { HttpError } from "@/services/http";
import { formatLocale } from "@/i18n/dynamic";
import { LoadingLabel } from "@/components/loading/loading-label";
import {
  showConfirmToast,
  showErrorToast,
  showInfoToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
  showSuccessToast,
} from "@/utils/toaster/toaster";

const customerService = new CustomerService();

const inputClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary";

// Customers asked to answer this form (T2.5.7). Each gets a personal link:
// answering through it ties the response to them without asking for their
// details. Only for public questionnaires that take customers and aren't
// anonymous.
export default function CustomerAssignmentsPanel({ form }: { form: FormRead }) {
  const t = useTranslations("builder.customers");
  const tc = useTranslations("common");
  const publicOrigin = usePublicOrigin();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<CustomerSummary[]>([]);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  // emailing the personal links (T2.6.2): everyone, or one assignment's id
  const [message, setMessage] = useState("");
  const [emailLocale, setEmailLocale] = useState<"en" | "ar">(locale === "ar" ? "ar" : "en");
  const [channel, setChannel] = useState<"email" | "sms" | "whatsapp">("email");
  const [emailing, setEmailing] = useState<"all" | number | null>(null);
  const [status, setStatus] = useState<"" | "pending" | "answered" | "overdue">("");
  // bumped after a change, to load the list again
  const [reload, setReload] = useState(0);
  const listKey = `${status}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; items: CustomerAssignment[] } | null>(null);
  const rows = loaded?.key === listKey ? loaded.items : null;
  const load = () => setReload((n) => n + 1);

  const anonymous = !!(form.settings as { anonymous?: boolean } | null)?.anonymous;
  const takesCustomers = form.type === "questionnaire" && (form.submitter_type ?? []).includes("customer") && !anonymous;

  useEffect(() => {
    if (!open || !takesCustomers) return;
    let cancelled = false;
    const key = listKey;
    customerService
      .formAssignments(form.id, { status: status || undefined, limit: 200 })
      .then((res) => !cancelled && setLoaded({ key, items: res.items }))
      .catch(() => !cancelled && setLoaded({ key, items: [] }));
    return () => {
      cancelled = true;
    };
  }, [open, takesCustomers, form.id, status, listKey]);

  useEffect(() => {
    if (!open || !takesCustomers) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await customerService.list({ search: search.trim() || undefined, limit: 20 });
        if (!cancelled) setFound(res.items);
      } catch {
        if (!cancelled) setFound([]);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, takesCustomers, search]);

  if (!takesCustomers) return null;

  function toggle(c: CustomerSummary) {
    setPicked((p) => {
      const next = { ...p };
      if (next[c.id]) delete next[c.id];
      else next[c.id] = `${c.first_name} ${c.last_name}`;
      return next;
    });
  }

  async function assign() {
    const ids = Object.keys(picked).map(Number);
    if (ids.length === 0) return;
    setBusy(true);
    try {
      const res = await customerService.assign(form.id, ids, due ? new Date(due).toISOString() : null);
      showSuccessToast(t("assigned", { created: res.created, existing: res.already_assigned }));
      setPicked({});
      load();
    } catch (err) {
      showErrorToast(err instanceof HttpError ? err.message : t("assignFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function sendEmails(to: "all" | number) {
    setEmailing(to);
    try {
      const res = await customerService.invite(form.id, {
        ...(to === "all" ? {} : { assignment_ids: [to] }),
        message: message.trim() || null,
        locale: emailLocale,
        channel,
      });
      if (res.no_phone > 0) showInfoToast(t("email.noPhone", { count: res.no_phone }));
      if (res.queued > 0) showSuccessToast(res.more ? t("email.queuedMore", { count: res.queued }) : t("email.queued", { count: res.queued }));
      else showInfoToast(to === "all" ? t("email.nobody") : t("email.recent"));
      load();
    } catch (err) {
      showErrorToast(err instanceof HttpError ? err.message : t("email.failed"));
    } finally {
      setEmailing(null);
    }
  }

  function emailEveryone() {
    showConfirmToast({
      title: t("email.confirmTitle"),
      message: t("email.confirmBody"),
      confirmText: t("email.send"),
      cancelText: tc("cancel"),
      onConfirm: () => sendEmails("all"),
    });
  }

  // how far an invitation got, as one line
  function invitation(a: CustomerAssignment): string {
    const at = (iso: string | null) => (iso ? new Date(iso).toLocaleString(formatLocale(locale), { dateStyle: "short", timeStyle: "short" }) : "");
    const parts: string[] = [];
    if (a.email_status === "sent") parts.push(t("email.sentAt", { date: at(a.email_sent_at) }));
    else if (a.email_status) parts.push(t(`email.status.${a.email_status}`));
    if (a.opened_at) parts.push(t("email.openedAt", { date: at(a.opened_at) }));
    return parts.join(" · ") || "—";
  }

  async function copy(a: CustomerAssignment) {
    const link = inviteLink(a, publicOrigin);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      showSuccessToast(tc("copied"));
    } catch {
      showErrorToast(t("copyFailed"));
    }
  }

  function remove(a: CustomerAssignment) {
    showConfirmToast({
      title: t("removeTitle"),
      message: t("removeBody", { name: a.customer_name ?? "" }),
      confirmText: tc("remove"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("working"));
        try {
          await customerService.unassign(form.id, a.id);
          showLoadingSuccess(toastId, t("removed"));
          load();
        } catch (err) {
          showLoadingError(toastId, err instanceof HttpError ? err.message : t("removeFailed"));
        }
      },
    });
  }

  const pickedCount = Object.keys(picked).length;
  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-6 py-4 text-start rounded-lg hover:bg-muted/40"
      >
        <UserStar className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium text-foreground">{t("title")}</span>
        <ChevronDown className={["h-4 w-4 text-muted-foreground transition-transform", open ? "rotate-180" : ""].join(" ")} />
      </button>
      {open && (
        <div className="px-6 pb-6 flex flex-col gap-4">
          <p className="text-xs text-muted-foreground">{form.public_token ? t("hint") : t("noPublicLink")}</p>

          {form.public_token && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{t("find")}</span>
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("findPlaceholder")}
                    className={inputClass}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{t("due")}</span>
                  <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} className={inputClass} />
                </label>
              </div>
              <ul className="max-h-48 overflow-y-auto rounded-md border border-border divide-y divide-border text-sm">
                {found.length === 0 ? (
                  <li className="px-3 py-2 text-muted-foreground">{t("noCustomers")}</li>
                ) : (
                  found.map((c) => (
                    <li key={c.id}>
                      <label className="flex items-center gap-2 px-3 py-2 hover:bg-accent cursor-pointer">
                        <input type="checkbox" checked={!!picked[c.id]} onChange={() => toggle(c)} className="h-4 w-4 accent-primary" />
                        <span className="flex-1">{c.first_name} {c.last_name}</span>
                        <span className="text-xs text-muted-foreground" dir="ltr">{c.email}</span>
                      </label>
                    </li>
                  ))
                )}
              </ul>
              <button
                type="button"
                onClick={() => void assign()}
                disabled={busy || pickedCount === 0}
                aria-busy={busy}
                className="self-start inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {busy ? t("assigning") : t("assign", { count: pickedCount })}
              </button>
            </>
          )}

          {form.public_token && rows !== null && rows.some((a) => a.status !== "answered") && (
            <fieldset className="flex flex-col gap-3 rounded-md border border-border p-3">
              <legend className="px-1 text-sm font-medium">{t("email.title")}</legend>
              <p className="text-xs text-muted-foreground">{t("email.hint")}</p>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{t("email.message")}</span>
                <textarea
                  value={message}
                  maxLength={1000}
                  rows={2}
                  dir="auto"
                  onChange={(e) => setMessage(e.target.value)}
                  className={[inputClass, "resize-y"].join(" ")}
                />
              </label>
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{t("email.channel")}</span>
                  <select
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as typeof channel)}
                    data-testid="invite-channel"
                    className={inputClass}
                  >
                    <option value="email">{t("email.channels.email")}</option>
                    <option value="sms">{t("email.channels.sms")}</option>
                    <option value="whatsapp">{t("email.channels.whatsapp")}</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{t("email.language")}</span>
                  <select value={emailLocale} onChange={(e) => setEmailLocale(e.target.value as "en" | "ar")} className={inputClass}>
                    <option value="en">{t("email.english")}</option>
                    <option value="ar">{t("email.arabic")}</option>
                  </select>
                </label>
                <button
                  type="button"
                  onClick={emailEveryone}
                  disabled={emailing !== null}
                  aria-busy={emailing === "all"}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {emailing === "all" ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Mail className="h-4 w-4" aria-hidden="true" />
                  )}
                  {emailing === "all" ? t("email.sending") : t("email.sendAll")}
                </button>
              </div>
            </fieldset>
          )}

          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{t("list")}</span>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              aria-label={t("filter")}
              className={[inputClass, "ms-auto py-1"].join(" ")}
            >
              <option value="">{t("all")}</option>
              <option value="pending">{t("statuses.pending")}</option>
              <option value="overdue">{t("statuses.overdue")}</option>
              <option value="answered">{t("statuses.answered")}</option>
            </select>
          </div>
          <div className="overflow-x-auto">
            {rows === null ? (
              <LoadingLabel label={tc("loading")} />
            ) : rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("none")}</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-muted text-muted-foreground text-xs uppercase">
                  <tr>
                    <th className="p-2 text-start">{t("customer")}</th>
                    <th className="p-2 text-start whitespace-nowrap">{t("status")}</th>
                    <th className="p-2 text-start whitespace-nowrap">{t("email.column")}</th>
                    <th className="p-2 text-start whitespace-nowrap">{t("due")}</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.id} className="border-t border-border hover:bg-accent">
                      <td className="p-2">
                        <div>{a.customer_name}</div>
                        <div className="text-xs text-muted-foreground" dir="ltr">{a.customer_email}</div>
                      </td>
                      <td className="p-2 whitespace-nowrap">{t(`statuses.${a.status}`)}</td>
                      <td className={["p-2 text-xs", a.email_status === "failed" ? "text-destructive" : "text-muted-foreground"].join(" ")}>
                        {invitation(a)}
                      </td>
                      <td className="p-2 whitespace-nowrap">{a.due_at ? new Date(a.due_at).toLocaleString() : "—"}</td>
                      <td className="p-2 whitespace-nowrap text-end">
                        <div className="inline-flex gap-1">
                          {a.invite_token && a.status !== "answered" && (
                            <button
                              type="button"
                              onClick={() => void sendEmails(a.id)}
                              disabled={emailing !== null}
                              aria-busy={emailing === a.id}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border text-xs hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {emailing === a.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              {a.email_count > 0 ? t("email.remind") : t("email.one")}
                            </button>
                          )}
                          {a.invite_token && a.status !== "answered" && (
                            <button
                              type="button"
                              onClick={() => void copy(a)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border text-xs hover:bg-muted/60"
                            >
                              <Copy className="h-3.5 w-3.5" /> {t("copyLink")}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => remove(a)}
                            aria-label={tc("remove")}
                            title={tc("remove")}
                            className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-muted/60"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
