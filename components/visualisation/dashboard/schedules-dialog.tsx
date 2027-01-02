"use client";

import { useCallback, useState } from "react";
import { Loader2, Pause, Play, Plus, Trash2, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { EmployeePicker } from "@/components/employee-picker";
import { button, field, iconButton, primaryButton } from "@/components/workflow/canvas/styles";
import { formatLocale } from "@/i18n/dynamic";
import type { Recipient, Schedule, ScheduleWrite } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";
import { showConfirmToast, showErrorToast, showLoadingError, showLoadingSuccess, showLoadingToast, showSuccessToast } from "@/utils/toaster/toaster";
import { DialogFrame } from "./dialog-frame";
import { useOpened } from "./use-opened";

const service = new DashboardService();
const MOST = 50;
const FREQUENCIES = ["daily", "weekly", "monthly"] as const;
const PERIODS = ["all", "day", "week", "month"] as const;
// a Monday: the API's day 0
const MONDAY = Date.UTC(2027, 0, 4);

/** When the dashboard is sent, and to whom (T4.9.4). */
export function SchedulesDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const t = useTranslations("visualisation.schedules");
  const tc = useTranslations("common");
  const locale = formatLocale(useLocale());
  const { user } = useAuth();
  const { opened, retry } = useOpened(useCallback(() => service.schedules(id), [id]));
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Omit<ScheduleWrite, "recipient_ids" | "is_active">>({ frequency: "weekly", day: 0, hour: 8, period: "week" });
  const [people, setPeople] = useState<Recipient[]>(() => (user ? [{ id: user.id, name: t("me") }] : []));

  const weekday = (day: number) => new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(MONDAY + day * 86_400_000));
  const clock = (hour: number) => new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date(MONDAY + hour * 3_600_000));
  const when = (s: Schedule) => {
    const hour = clock(s.hour);
    if (s.frequency === "daily") return t("daily", { hour });
    return s.frequency === "weekly" ? t("weekly", { day: weekday(s.day ?? 0), hour }) : t("monthly", { day: s.day ?? 1, hour });
  };
  const next = (s: Schedule) =>
    s.next_run_at
      ? t("next", { at: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: s.timezone }).format(new Date(s.next_run_at)) })
      : t("paused");

  async function doing(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      showSuccessToast(done);
      retry();
      return true;
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : tc("unknownError"));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const create = async () => {
    const made = await doing(() => service.createSchedule(id, { ...draft, recipient_ids: people.map((p) => p.id), is_active: true }), t("created"));
    if (made) setAdding(false);
  };
  const toggle = (s: Schedule) =>
    doing(
      () =>
        service.updateSchedule(id, s.id, {
          frequency: s.frequency, day: s.day, hour: s.hour, period: s.period, recipient_ids: s.recipients.map((p) => p.id), is_active: !s.is_active,
        }),
      t(s.is_active ? "pausedNow" : "resumedNow"),
    );
  async function remove(s: Schedule) {
    setBusy(true);
    const toastId = showLoadingToast(tc("deleting"));
    try {
      await service.removeSchedule(id, s.id);
      showLoadingSuccess(toastId, t("deleted"));
      retry();
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : tc("unknownError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogFrame title={t("title")} hint={t("hint")} busy={busy} opened={opened} retry={retry} onClose={onClose}>
      {({ items, timezone }) => (
        <>
          {items.length === 0 && !adding && <p className="text-sm text-muted-foreground">{t("none")}</p>}
          <ul className="flex flex-col gap-3">
            {items.map((s) => (
              <li key={s.id} className="flex items-start gap-2 rounded-md border border-border p-3">
                <div className="min-w-0 flex-1 text-sm text-foreground">
                  <p className="font-medium">{when(s)}</p>
                  <p className="text-xs text-muted-foreground">{t(`periods.${s.period}`)}</p>
                  <p className="text-xs text-muted-foreground">{next(s)}</p>
                  <p className="text-xs break-words text-muted-foreground">{t("to", { names: s.recipients.map((p) => p.name ?? t("unnamed")).join(t("comma")) })}</p>
                  {s.some_skipped && <p className="mt-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-xs text-foreground">{t("someSkipped")}</p>}
                </div>
                <button type="button" className={iconButton} disabled={busy} onClick={() => void toggle(s)} aria-label={t(s.is_active ? "pause" : "resume", { when: when(s) })} title={t(s.is_active ? "pause" : "resume", { when: when(s) })}>
                  {s.is_active ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
                </button>
                <button
                  type="button" className={`${iconButton} hover:text-destructive`} disabled={busy} aria-label={t("delete", { when: when(s) })} title={t("delete", { when: when(s) })}
                  onClick={() => showConfirmToast({ title: t("deleteTitle"), message: t("deleteBody"), confirmText: tc("delete"), cancelText: tc("cancel"), onConfirm: () => void remove(s) })}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {!adding ? (
            <button type="button" className={`${button} self-start`} disabled={busy} onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t("add")}
            </button>
          ) : (
            <fieldset disabled={busy} className="flex flex-col gap-3 rounded-md border border-border p-3">
              <legend className="px-1 text-sm font-medium text-foreground">{t("add")}</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                <select
                  aria-label={t("frequency")} value={draft.frequency} className={`${field} cursor-pointer`}
                  onChange={(e) => {
                    const frequency = e.target.value as ScheduleWrite["frequency"];
                    setDraft({ ...draft, frequency, day: { daily: null, weekly: 0, monthly: 1 }[frequency] });
                  }}
                >
                  {FREQUENCIES.map((f) => <option key={f} value={f}>{t(`frequencies.${f}`)}</option>)}
                </select>
                {draft.frequency !== "daily" && (
                  <select aria-label={t("day")} value={draft.day ?? 0} className={`${field} cursor-pointer`} onChange={(e) => setDraft({ ...draft, day: Number(e.target.value) })}>
                    {draft.frequency === "weekly"
                      ? [0, 1, 2, 3, 4, 5, 6].map((d) => <option key={d} value={d}>{weekday(d)}</option>)
                      : Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>{t("dayOfMonth", { day: i + 1 })}</option>)}
                  </select>
                )}
                <select aria-label={t("hour")} value={draft.hour} className={`${field} cursor-pointer`} onChange={(e) => setDraft({ ...draft, hour: Number(e.target.value) })}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{clock(h)}</option>)}
                </select>
              </div>
              <p className="text-xs text-muted-foreground">{t("zone", { zone: timezone })}</p>
              <select aria-label={t("period")} value={draft.period} className={`${field} cursor-pointer`} onChange={(e) => setDraft({ ...draft, period: e.target.value as ScheduleWrite["period"] })}>
                {PERIODS.map((p) => <option key={p} value={p}>{t(`periods.${p}`)}</option>)}
              </select>
              <ul aria-label={t("recipients")} className="flex flex-wrap gap-2">
                {people.map((p) => (
                  <li key={p.id} className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-foreground">
                    <bdi>{p.name}</bdi>
                    <button type="button" className="cursor-pointer rounded-full p-0.5 hover:bg-accent" onClick={() => setPeople(people.filter((o) => o.id !== p.id))} aria-label={t("removePerson", { name: p.name ?? "" })}>
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
              {people.length < MOST && (
                <EmployeePicker id="send-to" value={null} placeholder={t("addPerson")} scope="units" onChange={(p) => p && !people.some((o) => o.id === p.id) && setPeople([...people, p])} />
              )}
              <button type="button" className={`${primaryButton} self-start`} disabled={busy || people.length === 0} onClick={() => void create()}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {busy ? tc("saving") : tc("save")}
              </button>
            </fieldset>
          )}
        </>
      )}
    </DialogFrame>
  );
}
