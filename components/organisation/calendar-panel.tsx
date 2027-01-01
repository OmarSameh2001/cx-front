"use client";

// The organisation's working days, hours and holidays (E3.6, T4.2.3). Leave
// requests and deadlines count with them. Admin only. Saving replaces the
// whole calendar, so it is read again first: what someone else saved
// meanwhile is never dropped without a word. A unit may have its own
// (E4.2a); until then it is shown the organisation's, not to be edited.

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus, RotateCw, Save, Trash2, TriangleAlert, Undo2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { TimezonePicker } from "@/components/organisation/timezone-picker";
import { useLeaveGuard } from "@/components/workflow/canvas/use-leave-guard";
import { LookupPicker } from "@/components/workflow/settings/id-picker";
import {
  MAX_HOLIDAYS, type BusinessCalendar, type BusinessCalendarRead, type CalendarUnit,
} from "@/dto/calendar/calendar";
import { formatLocale } from "@/i18n/dynamic";
import { BusinessCalendarService } from "@/services/calendar/calendar";
import { HttpError } from "@/services/http";
import { daysBetween, mergeCalendars, plain, sameCalendar, todayIn } from "@/utils/calendar/calendar";
import {
  showConfirmToast, showInfoToast, showLoadingError, showLoadingSuccess, showLoadingToast,
} from "@/utils/toaster/toaster";

const service = new BusinessCalendarService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground aria-invalid:border-destructive disabled:opacity-60";
const buttonCls =
  "inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";
const plainButton = `${buttonCls} border border-border bg-background text-foreground hover:bg-accent`;

type Field = "timezone" | "weekend" | "hours" | "holidays";
type Errors = Partial<Record<Field, string>>;

const FIELD_OF_CODE: Record<string, Field> = {
  "calendars.unknown_timezone": "timezone",
  "calendars.weekend_repeated": "weekend",
  "calendars.hours_order": "hours",
  "calendars.holiday_repeated": "holidays",
};
const FIELD_OF_KEY: Record<string, Field> = {
  timezone: "timezone", weekend_days: "weekend", work_start: "hours", work_end: "hours", holidays: "holidays",
};

/** Which part of the form the API's refusal is about; null: none of them. */
function fieldOf(e: unknown): Field | null {
  if (!(e instanceof HttpError)) return null;
  if (e.code && FIELD_OF_CODE[e.code]) return FIELD_OF_CODE[e.code];
  // "body.holidays.3.name"
  return FIELD_OF_KEY[e.fields[0]?.split(".")[1] ?? ""] ?? null;
}

export default function CalendarPanel() {
  const { isAdmin, user } = useAuth();
  return isAdmin || user?.is_platform_admin ? <Panel /> : null;
}

function Panel() {
  const t = useTranslations("organisation.calendar");
  const tc = useTranslations("common");
  // whose calendar is on the page; null: the organisation's
  const [unit, setUnit] = useState<CalendarUnit | null>(null);
  const unitId = unit?.id ?? null;
  const [withOwn, setWithOwn] = useState<CalendarUnit[]>([]);
  // a unit without its own is being given one
  const [giving, setGiving] = useState(false);
  const [removing, setRemoving] = useState(false);
  // the latest one asked for: a late answer for another unit is dropped
  const asked = useRef(0);
  // as it was last read, and as it is on the page
  const [base, setBase] = useState<BusinessCalendarRead | null>(null);
  const [draft, setDraft] = useState<BusinessCalendar | null>(null);
  // what someone else saved since then
  const [theirs, setTheirs] = useState<BusinessCalendarRead | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [saving, setSaving] = useState(false);

  const show = useCallback((read: BusinessCalendarRead) => {
    setBase(read);
    setDraft(plain(read));
    setTheirs(null);
    setErrors({});
    setFailed(false);
    setGiving(false);
  }, []);
  // nothing of the language in it: switching it must not read over the edits
  const load = useCallback(() => {
    const mine = ++asked.current;
    return service.read(unitId)
      .then((read) => { if (mine === asked.current) show(read); })
      .catch(() => { if (mine === asked.current) setFailed(true); });
  }, [show, unitId]);
  useEffect(() => {
    void load();
  }, [load]);

  // only shortcuts: without them every unit is still found by the picker
  const loadWithOwn = useCallback(() => service.units().then(setWithOwn).catch(() => undefined), []);
  useEffect(() => {
    void loadWithOwn();
  }, [loadWithOwn]);

  const changed = !!base && !!draft && !sameCalendar(base, draft);
  useLeaveGuard(changed, () => base && show(base));
  useEffect(() => {
    if (!changed) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [changed]);

  async function retry() {
    setRetrying(true);
    await load();
    setRetrying(false);
  }

  function change(part: Partial<BusinessCalendar>, field: Field) {
    setDraft((d) => d && { ...d, ...part });
    setErrors((e) => ({ ...e, [field]: undefined }));
  }

  function open(next: CalendarUnit | null) {
    if ((next?.id ?? null) === unitId) return;
    setUnit(next);
    setBase(null);
    setDraft(null);
    setTheirs(null);
    setGiving(false);
    setFailed(false);
  }

  function pick(next: CalendarUnit | null) {
    if (!changed || (next?.id ?? null) === unitId) return open(next);
    showConfirmToast({
      title: t("discardTitle"),
      message: t("discardBody"),
      confirmText: t("discard"),
      cancelText: tc("cancel"),
      onConfirm: () => open(next),
    });
  }

  function returnToOrganisation(of: CalendarUnit) {
    // the answer is for the page as it is now, not for a unit picked later
    const at = asked.current;
    showConfirmToast({
      title: t("useOrganisationTitle"),
      message: t("useOrganisationBody", { unit: of.name }),
      confirmText: t("useOrganisation"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        setRemoving(true);
        try {
          const read = await service.remove(of.id);
          if (at === asked.current) show(read);
          showLoadingSuccess(toastId, t("removed", { unit: of.name }));
          void loadWithOwn();
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("removeFailed"));
        } finally {
          setRemoving(false);
        }
      },
    });
  }

  async function save() {
    if (!draft || !base || saving) return;
    // the answer is for the page as it is now, not for a unit picked meanwhile
    const at = asked.current;
    const toastId = showLoadingToast(tc("saving"));
    setSaving(true);
    setErrors({});
    try {
      const now = await service.read(unitId);
      // a unit given its own, or returned, by someone else counts too
      if (now.inherited !== base.inherited || (!sameCalendar(now, base) && !sameCalendar(now, draft))) {
        if (at === asked.current) setTheirs(now);
        showLoadingError(toastId, t("conflictTitle"));
        return;
      }
      const saved = await service.save(plain(draft), unitId);
      if (at === asked.current) show(saved);
      showLoadingSuccess(toastId, t("saved"));
      void loadWithOwn();
    } catch (e) {
      const message = e instanceof Error ? e.message : t("saveFailed");
      const field = fieldOf(e);
      if (field && at === asked.current) setErrors({ [field]: message });
      showLoadingError(toastId, message);
    } finally {
      setSaving(false);
    }
  }

  function merge() {
    if (!base || !draft || !theirs) return;
    setDraft(mergeCalendars(base, draft, theirs));
    setBase(theirs);
    setTheirs(null);
    setGiving(theirs.inherited);
  }

  const problems: Errors = {};
  if (draft) {
    if (draft.weekend_days.length > 6) problems.weekend = t("weekendAll");
    if (!draft.work_start || !draft.work_end) problems.hours = t("hoursMissing");
    else if (draft.work_start >= draft.work_end) problems.hours = t("hoursOrder");
  }
  const shown: Errors = { ...errors, ...problems };
  const valid = Object.keys(problems).length === 0;
  const busy = saving || removing;
  // the organisation's, shown for a unit: nothing to edit until it gets its own
  const locked = busy || (!!base?.inherited && !giving);
  const savable = !!base && !locked && (changed || base.is_default || base.inherited);

  return (
    <section
      aria-labelledby="calendar-title"
      className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-4"
    >
      <div>
        <h2 id="calendar-title" className="text-base font-semibold text-foreground">{t("title")}</h2>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex w-full flex-col gap-1 sm:max-w-sm">
          <label htmlFor="calendar-unit" className="text-xs text-muted-foreground">{t("whose")}</label>
          <LookupPicker
            id="calendar-unit"
            kind="units"
            label={t("whose")}
            value={unitId}
            name={unit?.name ?? null}
            placeholder={t("wholeOrganisation")}
            clearable
            disabled={busy}
            onPick={(id, name) => pick({ id, name })}
            onClear={() => pick(null)}
          />
        </div>
        {withOwn.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{t("withOwn")}</span>
            {withOwn.map((u) => (
              <button
                key={u.id}
                type="button"
                disabled={busy}
                aria-pressed={u.id === unitId}
                onClick={() => pick(u)}
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-accent aria-pressed:border-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                <bdi>{u.name}</bdi>
              </button>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t("unitHint")}</p>
      </div>

      {!base || !draft ? (
        failed ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-destructive">{t("loadFailed")}</p>
            <button type="button" onClick={() => void retry()} disabled={retrying} className={plainButton}>
              {retrying ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RotateCw className="h-4 w-4" aria-hidden="true" />}
              {tc("retry")}
            </button>
          </div>
        ) : (
          <LoadingLabel label={tc("loading")} />
        )
      ) : (
        <form
          key={unitId ?? "organisation"}
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && savable) void save();
          }}
        >
          {unit && base.inherited && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground">
              <p role="status">{t(giving ? "giving" : "inherited", { unit: unit.name })}</p>
              {giving ? (
                <button type="button" onClick={() => show(base)} disabled={busy} className={plainButton}>{tc("cancel")}</button>
              ) : (
                <button type="button" onClick={() => setGiving(true)} disabled={busy} className={plainButton}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t("giveOwn")}
                </button>
              )}
            </div>
          )}
          {base.is_default && (
            <p role="note" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground">{t("isDefault")}</p>
          )}
          {theirs && (
            <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-3 text-sm text-foreground">
              <p className="flex items-start gap-2 font-medium">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {t("conflictTitle")}
              </p>
              <p>{t("conflictBody")}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={merge} className={`${buttonCls} bg-primary text-primary-foreground hover:bg-primary/90`}>{t("merge")}</button>
                <button type="button" onClick={() => show(theirs)} className={plainButton}>{t("takeTheirs")}</button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="calendar-timezone" className="text-xs text-muted-foreground">{t("timezone")}</label>
              <TimezonePicker
                id="calendar-timezone"
                value={draft.timezone}
                onPick={(timezone) => change({ timezone }, "timezone")}
                disabled={locked}
                aria-invalid={shown.timezone ? true : undefined}
                aria-describedby={shown.timezone ? "calendar-timezone-error" : undefined}
              />
              <FieldError id="calendar-timezone-error" text={shown.timezone} />
            </div>
            <fieldset className="flex min-w-0 flex-col gap-1" aria-describedby={shown.hours ? "calendar-hours-error" : undefined}>
              <legend className="mb-1 text-xs text-muted-foreground">{t("hours")}</legend>
              <div className="flex items-center gap-2">
                {(["work_start", "work_end"] as const).map((key) => (
                  <label key={key} className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
                    {t(key === "work_start" ? "from" : "to")}
                    <input
                      type="time"
                      value={draft[key]}
                      onChange={(e) => change({ [key]: e.target.value }, "hours")}
                      disabled={locked}
                      aria-invalid={!!shown.hours}
                      className={inputCls}
                    />
                  </label>
                ))}
              </div>
              <FieldError id="calendar-hours-error" text={shown.hours} />
            </fieldset>
          </div>

          <Weekend value={draft.weekend_days} error={shown.weekend} disabled={locked} onChange={(weekend_days) => change({ weekend_days }, "weekend")} />
          <Holidays draft={draft} error={shown.holidays} disabled={locked} onChange={(holidays) => change({ holidays }, "holidays")} />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={!valid || !!theirs || !savable}
              className={`${buttonCls} bg-primary text-primary-foreground hover:bg-primary/90`}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              {saving ? tc("saving") : tc("save")}
            </button>
            {changed && !theirs && (
              <>
                <button type="button" onClick={() => show(base)} disabled={saving} className={plainButton}>
                  <Undo2 className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
                  {t("undo")}
                </button>
                <span role="status" className="text-sm text-muted-foreground">{t("unsaved")}</span>
              </>
            )}
            {unit && !base.inherited && (
              <button type="button" onClick={() => returnToOrganisation(unit)} disabled={busy} className={`${plainButton} ms-auto`}>
                {removing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Undo2 className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />}
                {t("useOrganisation")}
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

function FieldError({ id, text }: { id: string; text?: string }) {
  return text ? <p id={id} role="alert" className="text-xs text-destructive">{text}</p> : null;
}

/** A day of a calendar date, which has no time and no zone, in the reader's language. */
function useDayText() {
  const locale = formatLocale(useLocale());
  return (date: string, options: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "long", year: "numeric" }) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

function Weekend({ value, error, disabled, onChange }: {
  value: number[]; error?: string; disabled: boolean; onChange: (days: number[]) => void;
}) {
  const t = useTranslations("organisation.calendar");
  const dayText = useDayText();
  return (
    <fieldset className="flex min-w-0 flex-col gap-1" aria-describedby="calendar-weekend-hint">
      <legend className="mb-1 text-xs text-muted-foreground">{t("weekend")}</legend>
      <div className="flex flex-wrap gap-2">
        {[1, 2, 3, 4, 5, 6, 7].map((day) => (
          <label
            key={day}
            className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground hover:bg-accent has-[:checked]:border-primary has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60"
          >
            <input
              type="checkbox"
              checked={value.includes(day)}
              disabled={disabled}
              onChange={(e) => onChange(e.target.checked ? [...value, day].sort((a, b) => a - b) : value.filter((d) => d !== day))}
              className="h-4 w-4 accent-primary"
            />
            {/* 1 January 2024 was a Monday */}
            {dayText(`2024-01-0${day}`, { weekday: "long" })}
          </label>
        ))}
      </div>
      <p id="calendar-weekend-hint" className="text-xs text-muted-foreground">{t("weekendHint")}</p>
      <FieldError id="calendar-weekend-error" text={error} />
    </fieldset>
  );
}

function Holidays({ draft, error, disabled, onChange }: {
  draft: BusinessCalendar; error?: string; disabled: boolean; onChange: (holidays: BusinessCalendar["holidays"]) => void;
}) {
  const t = useTranslations("organisation.calendar");
  const dayText = useDayText();
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [name, setName] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  const today = todayIn(draft.timezone);
  const upcoming = draft.holidays.filter((h) => h.date >= today);
  // the last one to have been first
  const past = draft.holidays.filter((h) => h.date < today).reverse();

  function add() {
    if (!first) return setAddError(t("pickDay"));
    if (last && last < first) return setAddError(t("rangeOrder"));
    const there = new Set(draft.holidays.map((h) => h.date));
    const days = daysBetween(first, last || first, MAX_HOLIDAYS).filter((d) => !there.has(d));
    if (days.length === 0) return setAddError(t("already"));
    if (days.length + there.size > MAX_HOLIDAYS) return setAddError(t("tooMany", { max: MAX_HOLIDAYS }));
    onChange([...draft.holidays, ...days.map((date) => ({ date, name: name.trim() }))].sort((a, b) => a.date.localeCompare(b.date)));
    showInfoToast(t("added", { count: days.length }));
    setFirst("");
    setLast("");
    setName("");
    setAddError(null);
  }

  // Enter in one of these adds the holiday; it doesn't save the calendar
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    add();
  };

  const rows = (list: BusinessCalendar["holidays"]) => (
    <ul className="flex flex-col divide-y divide-border">
      {list.map((h) => {
        const day = dayText(h.date);
        return (
          <li key={h.date} className="flex flex-wrap items-center gap-2 py-2">
            <span className="w-44 shrink-0 text-sm text-foreground">{day}</span>
            <input
              dir="auto"
              value={h.name}
              maxLength={120}
              disabled={disabled}
              aria-label={t("nameOf", { date: day })}
              placeholder={t("holidayName")}
              onChange={(e) => onChange(draft.holidays.map((x) => (x.date === h.date ? { ...x, name: e.target.value } : x)))}
              className={`${inputCls} flex-1 basis-40`}
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(draft.holidays.filter((x) => x.date !== h.date))}
              aria-label={t("removeDay", { date: day })}
              title={t("removeDay", { date: day })}
              className="rounded-md border border-border p-2 text-muted-foreground hover:bg-accent hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="text-sm font-semibold text-foreground">{t("holidays")}</legend>
      <p className="text-xs text-muted-foreground">{t("holidaysHint")}</p>
      <div className="flex flex-wrap items-end gap-2" onKeyDown={onEnter}>
        <label className="flex w-full flex-col gap-1 text-xs text-muted-foreground sm:w-40">
          {t("firstDay")}
          <input type="date" value={first} disabled={disabled} onChange={(e) => { setFirst(e.target.value); setAddError(null); }} className={inputCls} />
        </label>
        <label className="flex w-full flex-col gap-1 text-xs text-muted-foreground sm:w-48">
          {t("lastDay")}
          <input type="date" value={last} min={first || undefined} disabled={disabled} onChange={(e) => { setLast(e.target.value); setAddError(null); }} className={inputCls} />
        </label>
        <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-xs text-muted-foreground">
          {t("holidayName")}
          <input dir="auto" value={name} maxLength={120} disabled={disabled} placeholder={t("holidayNamePlaceholder")} onChange={(e) => setName(e.target.value)} className={inputCls} />
        </label>
        <button type="button" onClick={add} disabled={disabled} className={plainButton}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t("addHoliday")}
        </button>
      </div>
      <FieldError id="calendar-add-error" text={addError ?? undefined} />
      <FieldError id="calendar-holidays-error" text={error} />
      {upcoming.length > 0 ? rows(upcoming) : <p className="text-sm text-muted-foreground">{t("noneUpcoming")}</p>}
      {past.length > 0 && (
        <details className="rounded-md border border-border">
          <summary className="cursor-pointer rounded-md px-3 py-2 text-sm text-foreground hover:bg-accent">{t("past", { count: past.length })}</summary>
          <div className="px-3 pb-2">{rows(past)}</div>
        </details>
      )}
    </fieldset>
  );
}
