"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { EmployeesMultiSelect } from "@/components/employees-multi-select";
import { LOCALES } from "@/i18n/locales";
import { FormService } from "@/services/form/form";
import type {
  EndingScreen,
  FormBehaviour,
  FormSection,
  FormType,
  FormSummary,
  HiddenFieldDef,
  NotifyChannel,
} from "@/dto/form/form";

const formService = new FormService();

const CHANNELS: NotifyChannel[] = ["in_app", "email", "sms", "whatsapp", "slack"];
const HIDDEN_KEY = /^[a-z][a-z0-9_]{0,39}$/;

const inputClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary";

// <input type="datetime-local"> speaks local time without a zone; the API
// stores UTC with one.
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function numberOrNull(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A hidden field key a link may carry, or the reason it can't. */
export function hiddenKeyProblem(key: string): boolean {
  return !HIDDEN_KEY.test(key);
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{title}</h3>
        {hint && <p className="text-xs text-muted-foreground mt-0.5">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 mt-0.5 accent-primary"
      />
      <span className="flex flex-col">
        <span className="text-sm text-foreground">{label}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

// How the form takes responses (E2.2): dates, who answers and how often,
// what respondents see, who hears about responses, prefilled values and the
// ending screens. Closed until opened.
export default function SettingsEditor({
  value,
  onChange,
  formType,
  sections,
  formId,
}: {
  value: FormBehaviour;
  onChange: (next: FormBehaviour) => void;
  formType: FormType;
  sections: FormSection[];
  /** The form being edited, left out of the forms an ending can send on to. */
  formId?: number;
}) {
  const t = useTranslations("builder.behaviour");
  const [open, setOpen] = useState(false);
  // the forms an ending may send people on to (T2.11.6); the API checks again on save
  const [nextForms, setNextForms] = useState<FormSummary[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    formService
      .list({ is_active: true, is_archived: false, form_type: "questionnaire", limit: 200 })
      .then((page) => {
        if (alive) setNextForms(page.items.filter((f) => f.has_public_link && f.current_version_id && f.id !== formId));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, formId]);
  const set = (patch: Partial<FormBehaviour>) => onChange({ ...value, ...patch });
  const isQuestionnaire = formType === "questionnaire";

  const endings = value.endings ?? [];
  const hidden = value.hidden_fields ?? [];
  const notify = value.notify ?? { employee_ids: [], channels: ["in_app", "email"] as NotifyChannel[] };

  const setEnding = (id: number, patch: Partial<EndingScreen>) =>
    set({ endings: endings.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
  const addEnding = () =>
    set({ endings: [...endings, { id: Math.max(0, ...endings.map((e) => e.id)) + 1, title: "" }] });

  const setHidden = (i: number, patch: Partial<HiddenFieldDef>) =>
    set({ hidden_fields: hidden.map((h, j) => (j === i ? { ...h, ...patch } : h)) });

  // who and which branch a response is about (T2.5.1)
  const subject = value.subject ?? { employee: "off" as const, unit: "off" as const };
  const setSubject = (patch: Partial<typeof subject>) => set({ subject: { ...subject, ...patch } });

  const setNotify = (patch: Partial<typeof notify>) => {
    const next = { ...notify, ...patch };
    set({ notify: next.employee_ids.length > 0 ? next : null });
  };

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-6 py-4 text-start rounded-lg hover:bg-muted/40"
      >
        <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium text-foreground">{t("title")}</span>
        <ChevronDown className={["h-4 w-4 text-muted-foreground transition-transform", open ? "rotate-180" : ""].join(" ")} />
      </button>
      {open && (
        <div className="px-6 pb-6 flex flex-col gap-6">
          <Group title={t("dates")} hint={t("datesHint")}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{t("opensAt")}</span>
                <input
                  type="datetime-local"
                  value={toLocalInput(value.opens_at)}
                  onChange={(e) => set({ opens_at: fromLocalInput(e.target.value) })}
                  className={inputClass}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{t("closesAt")}</span>
                <input
                  type="datetime-local"
                  value={toLocalInput(value.closes_at)}
                  onChange={(e) => set({ closes_at: fromLocalInput(e.target.value) })}
                  className={inputClass}
                />
              </label>
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">{t("closedMessage")}</span>
              <textarea
                rows={2}
                maxLength={1000}
                value={value.closed_message ?? ""}
                onChange={(e) => set({ closed_message: e.target.value || null })}
                placeholder={t("closedMessagePlaceholder")}
                className={inputClass}
              />
            </label>
          </Group>

          <Group title={t("responses")}>
            <Toggle
              label={t("oneResponse")}
              hint={t("oneResponseHint")}
              checked={!!value.one_response_per_person}
              onChange={(one_response_per_person) => set({ one_response_per_person })}
            />
            {isQuestionnaire && (
              <Toggle
                label={t("anonymous")}
                hint={t("anonymousHint")}
                checked={!!value.anonymous}
                onChange={(anonymous) => set({ anonymous })}
              />
            )}
            <Toggle
              label={t("allowResume")}
              hint={t("allowResumeHint")}
              checked={!!value.allow_resume}
              onChange={(allow_resume) => set({ allow_resume })}
            />
            <Toggle
              label={t("captcha")}
              hint={t("captchaHint")}
              checked={value.captcha ?? true}
              onChange={(captcha) => set({ captcha })}
            />
            {isQuestionnaire && (
              <label className="flex flex-col gap-1 max-w-xs">
                <span className="text-sm text-foreground">{t("editWindow")}</span>
                <span className="text-xs text-muted-foreground">{t("editWindowHint")}</span>
                <input
                  type="number"
                  min={1}
                  value={value.edit_window_minutes ?? ""}
                  onChange={(e) => set({ edit_window_minutes: numberOrNull(e.target.value) })}
                  placeholder={t("editWindowOff")}
                  className={inputClass}
                />
              </label>
            )}
            <label className="flex flex-col gap-1 max-w-xs">
              <span className="text-sm text-foreground">{t("responseLimit")}</span>
              <span className="text-xs text-muted-foreground">{t("responseLimitHint")}</span>
              <input
                type="number"
                min={1}
                max={1000000}
                data-testid="response-limit"
                value={value.response_limit ?? ""}
                onChange={(e) => set({ response_limit: numberOrNull(e.target.value) })}
                placeholder={t("responseLimitOff")}
                className={inputClass}
              />
            </label>
            <Toggle
              label={t("consent")}
              hint={t("consentHint")}
              checked={!!value.consent}
              onChange={(on) => set({ consent: on ? { text: t("consentDefault"), required: true } : null })}
            />
            {value.consent && (
              <div className="flex flex-col gap-2 ps-6">
                <textarea
                  rows={3}
                  maxLength={2000}
                  data-testid="consent-text"
                  aria-label={t("consentText")}
                  value={value.consent.text}
                  onChange={(e) => set({ consent: { ...value.consent!, text: e.target.value } })}
                  className={inputClass}
                />
                <Toggle
                  label={t("consentRequired")}
                  checked={value.consent.required}
                  onChange={(required) => set({ consent: { ...value.consent!, required } })}
                />
              </div>
            )}
            {!isQuestionnaire && (
              <label className="flex flex-col gap-1 max-w-xs">
                <span className="text-sm text-foreground">{t("attemptPolicy")}</span>
                <span className="text-xs text-muted-foreground">{t("attemptPolicyHint")}</span>
                <select
                  value={value.attempt_policy ?? "all"}
                  onChange={(e) => set({ attempt_policy: e.target.value as NonNullable<FormBehaviour["attempt_policy"]> })}
                  data-testid="attempt-policy"
                  className={inputClass}
                >
                  {(["all", "best", "latest", "average"] as const).map((p) => (
                    <option key={p} value={p}>{t(`attemptPolicies.${p}`)}</option>
                  ))}
                </select>
              </label>
            )}
            {isQuestionnaire && (
              <Toggle
                label={t("emailReceipt")}
                hint={t("emailReceiptHint")}
                checked={!!value.email_receipt}
                onChange={(email_receipt) => set({ email_receipt })}
              />
            )}
          </Group>

          <Group title={t("display")}>
            <label className="flex flex-col gap-1 max-w-xs">
              <span className="text-sm text-foreground">{t("language")}</span>
              <span className="text-xs text-muted-foreground">{t("languageHint")}</span>
              <select
                value={value.language ?? "auto"}
                onChange={(e) => set({ language: e.target.value as FormBehaviour["language"] })}
                className={inputClass}
              >
                <option value="auto">{t("languageAuto")}</option>
                {LOCALES.map((l) => (
                  <option key={l.code} value={l.code} lang={l.code}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
            <Toggle
              label={t("shuffleQuestions")}
              hint={t("shuffleQuestionsHint")}
              checked={!!value.shuffle_questions}
              onChange={(shuffle_questions) => set({ shuffle_questions })}
            />
            <Toggle
              label={t("shuffleOptions")}
              checked={!!value.shuffle_options}
              onChange={(shuffle_options) => set({ shuffle_options })}
            />
            <Toggle
              label={t("showProgress")}
              checked={!!value.show_progress}
              onChange={(show_progress) => set({ show_progress })}
            />
            <Toggle
              label={t("hideQuestionNumbers")}
              hint={t("hideQuestionNumbersHint")}
              checked={!!value.hide_question_numbers}
              onChange={(hide_question_numbers) => set({ hide_question_numbers })}
            />
            <Toggle
              label={t("onePerScreen")}
              checked={value.layout === "one_per_screen"}
              onChange={(on) => set({ layout: on ? "one_per_screen" : "classic" })}
            />
          </Group>

          <Group title={t("notify")} hint={t("notifyHint")}>
            <EmployeesMultiSelect value={notify.employee_ids} onChange={(employee_ids) => setNotify({ employee_ids })} />
            {notify.employee_ids.length > 0 && (
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {CHANNELS.map((c) => (
                  <label key={c} className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={notify.channels.includes(c)}
                      onChange={(e) => {
                        const channels = e.target.checked
                          ? [...notify.channels, c]
                          : notify.channels.filter((x) => x !== c);
                        if (channels.length > 0) setNotify({ channels });
                      }}
                      className="h-4 w-4 accent-primary"
                    />
                    {t(`channel.${c}`)}
                  </label>
                ))}
              </div>
            )}
          </Group>

          <Group title={t("subject")} hint={t("subjectHint")}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(["employee", "unit"] as const).map((part) => (
                <label key={part} className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{t(`subjectPart.${part}`)}</span>
                  <select
                    value={subject[part]}
                    onChange={(e) => setSubject({ [part]: e.target.value as "off" | "optional" | "required" })}
                    className={inputClass}
                  >
                    {(["off", "optional", "required"] as const).map((mode) => (
                      <option key={mode} value={mode}>
                        {t(`subjectMode.${mode}`)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </Group>

          <Group title={t("hiddenFields")} hint={t("hiddenFieldsHint")}>
            {hidden.map((h, i) => {
              const bad = !!h.key && hiddenKeyProblem(h.key);
              return (
                <div key={i} className="flex flex-col sm:flex-row gap-2 sm:items-start">
                  <label className="flex flex-col gap-1 sm:w-48">
                    <span className="sr-only">{t("hiddenKey")}</span>
                    <input
                      value={h.key}
                      dir="ltr"
                      onChange={(e) => setHidden(i, { key: e.target.value.trim().toLowerCase() })}
                      placeholder={t("hiddenKeyPlaceholder")}
                      aria-invalid={bad}
                      className={[inputClass, "font-mono", bad ? "border-destructive" : ""].join(" ")}
                    />
                    {bad && <span className="text-xs text-destructive">{t("hiddenKeyRule")}</span>}
                  </label>
                  <input
                    value={h.label ?? ""}
                    onChange={(e) => setHidden(i, { label: e.target.value || null })}
                    placeholder={t("hiddenLabelPlaceholder")}
                    aria-label={t("hiddenLabel")}
                    className={[inputClass, "flex-1"].join(" ")}
                  />
                  <button
                    type="button"
                    onClick={() => set({ hidden_fields: hidden.filter((_, j) => j !== i) })}
                    aria-label={t("remove")}
                    title={t("remove")}
                    className="self-start p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-muted/60"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => set({ hidden_fields: [...hidden, { key: "" }] })}
              className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background text-xs text-foreground hover:bg-muted/60"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("addHiddenField")}
            </button>
          </Group>

          <Group title={t("endings")} hint={t("endingsHint")}>
            {endings.map((e, i) => (
              <div key={e.id} className="rounded-md border border-border p-4 flex flex-col gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{t("endingNumber", { number: i + 1 })}</span>
                  <button
                    type="button"
                    onClick={() => set({ endings: endings.filter((x) => x.id !== e.id) })}
                    aria-label={t("remove")}
                    title={t("remove")}
                    className="ms-auto p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-muted/60"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                <input
                  value={e.title}
                  maxLength={200}
                  onChange={(ev) => setEnding(e.id, { title: ev.target.value })}
                  placeholder={t("endingTitle")}
                  aria-label={t("endingTitle")}
                  className={inputClass}
                />
                <textarea
                  rows={2}
                  maxLength={5000}
                  value={e.message ?? ""}
                  onChange={(ev) => setEnding(e.id, { message: ev.target.value || null })}
                  placeholder={t("endingMessage")}
                  aria-label={t("endingMessage")}
                  className={inputClass}
                />
                <input
                  type="url"
                  dir="ltr"
                  value={e.redirect_url ?? ""}
                  onChange={(ev) => setEnding(e.id, { redirect_url: ev.target.value || null, next_form_id: null })}
                  placeholder={t("endingRedirect")}
                  aria-label={t("endingRedirect")}
                  className={inputClass}
                />
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{t("endingNextForm")}</span>
                  <select
                    value={e.next_form_id ?? ""}
                    onChange={(ev) =>
                      setEnding(e.id, { next_form_id: ev.target.value ? Number(ev.target.value) : null, redirect_url: null })
                    }
                    className={inputClass}
                  >
                    <option value="">{t("endingNextFormNone")}</option>
                    {e.next_form_id != null && !nextForms.some((f) => f.id === e.next_form_id) && (
                      <option value={e.next_form_id}>#{e.next_form_id}</option>
                    )}
                    {nextForms.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <span className="text-xs text-muted-foreground">{t("endingNextFormHint")}</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">{t("minScore")}</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={e.min_score ?? ""}
                      onChange={(ev) => setEnding(e.id, { min_score: numberOrNull(ev.target.value) })}
                      className={inputClass}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">{t("maxScore")}</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={e.max_score ?? ""}
                      onChange={(ev) => setEnding(e.id, { max_score: numberOrNull(ev.target.value) })}
                      className={inputClass}
                    />
                  </label>
                  {sections.length > 0 && (
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-muted-foreground">{t("endedOn")}</span>
                      <select
                        value={e.section_id ?? ""}
                        onChange={(ev) => setEnding(e.id, { section_id: ev.target.value ? Number(ev.target.value) : null })}
                        className={inputClass}
                      >
                        <option value="">{t("anySection")}</option>
                        {sections.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>
            ))}
            <button
              type="button"
              onClick={addEnding}
              className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background text-xs text-foreground hover:bg-muted/60"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("addEnding")}
            </button>
          </Group>
        </div>
      )}
    </section>
  );
}

/**
 * Settings ready to send: empty rows dropped (an ending without a title, a
 * hidden field without a key). Returns the first problem as a message key
 * of builder.behaviour, if any, so the page can say what to fix.
 */
export type BehaviourProblem = "hiddenKeyRule" | "hiddenKeyDuplicate" | "closesBeforeOpens" | "scoreRange";

export function cleanBehaviour(value: FormBehaviour): { settings: FormBehaviour; problem: BehaviourProblem | null } {
  const endings = (value.endings ?? []).filter((e) => e.title.trim());
  const hidden = (value.hidden_fields ?? []).filter((h) => h.key.trim());
  let problem: BehaviourProblem | null = null;
  if (hidden.some((h) => hiddenKeyProblem(h.key))) problem = "hiddenKeyRule";
  else if (new Set(hidden.map((h) => h.key)).size !== hidden.length) problem = "hiddenKeyDuplicate";
  else if (value.opens_at && value.closes_at && new Date(value.closes_at) <= new Date(value.opens_at))
    problem = "closesBeforeOpens";
  else if (endings.some((e) => e.min_score != null && e.max_score != null && e.min_score > e.max_score))
    problem = "scoreRange";
  return {
    settings: {
      ...value,
      endings: endings.map((e) => ({ ...e, title: e.title.trim() })),
      hidden_fields: hidden,
      // neither part asked: nothing to store
      subject:
        value.subject && (value.subject.employee !== "off" || value.subject.unit !== "off") ? value.subject : null,
    },
    problem,
  };
}

// Kept by the page itself (and sent top-level), so they never travel in here:
// in `settings` they would win over the page's own values.
const NOT_BEHAVIOUR = new Set(["theme", "time_limit_minutes", "max_attempts", "results_revealed"]);

/** The behaviour part of a form's stored settings. */
export function behaviourOf(settings: object | null | undefined): FormBehaviour {
  if (!settings) return {};
  return Object.fromEntries(Object.entries(settings).filter(([k]) => !NOT_BEHAVIOUR.has(k))) as FormBehaviour;
}
