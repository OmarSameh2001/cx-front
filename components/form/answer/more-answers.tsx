"use client";

// Answer inputs for the Google Forms options (E2.10): choices with "Other",
// dates without a year or with a time, durations, and several files.

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import type { FormFieldRead } from "@/dto/form/form";
import { splitChoices } from "@/dto/form/form-field";
import { isFileAnswer, type FileAnswer } from "@/dto/file/file";
import { MAX_OTHER_LENGTH } from "@/dto/form/question-config";
import { plainDigits } from "@/utils/form/digits";
import FileAnswerInput from "./file-answer-input";

interface Naming {
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

interface AnswerProps {
  field: FormFieldRead;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  naming?: Naming;
}

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:text-base";
const optionCls = "flex items-center gap-3 cursor-pointer text-sm text-foreground pointer-coarse:min-h-11";
const boxCls = "h-4 w-4 shrink-0 accent-primary pointer-coarse:h-5 pointer-coarse:w-5";

function asList(value: unknown, options?: string[] | null): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value) return splitChoices(value, options);
  return [];
}

// ── choices with "Other" (T2.10.2) and how many to pick (T2.10.3) ─────────────

/**
 * Single or multiple choice. With "Other" on, the respondent may write their
 * own answer instead of (or, for checkboxes, besides) the options: the answer
 * is then that text.
 */
export function ChoiceAnswer({
  field,
  value,
  onChange,
  disabled,
  naming,
  optionImage,
}: AnswerProps & { optionImage: (i: number) => string | null | undefined }) {
  const t = useTranslations("forms");
  const multiple = field.type === "multi_choice";
  const options = field.options ?? [];
  const config = field.config ?? {};
  const allowOther = !!config.allow_other;
  const picked = multiple ? asList(value, options) : typeof value === "string" ? [value] : [];
  // an answer that isn't an option is the "Other" text ("" while it's being started)
  const otherValue = allowOther ? picked.find((p) => !options.includes(p)) : undefined;
  const [otherPicked, setOtherPicked] = useState(otherValue !== undefined);
  const [otherText, setOtherText] = useState(otherValue ?? "");
  const otherOn = otherValue !== undefined || (otherPicked && (multiple || picked.length === 0));
  const shownText = otherValue ?? otherText;
  // "None of the above" (T2.11.9): picked on its own, so choosing it clears the others and any other choice clears it
  const exclusive = multiple ? config.exclusive_option ?? null : null;
  const chosen = picked.filter((p) => options.includes(p));
  const withoutExclusive = exclusive ? chosen.filter((s) => s !== exclusive) : chosen;

  const pickOption = (opt: string) => {
    if (disabled) return;
    if (!multiple) {
      setOtherPicked(false);
      return onChange(opt);
    }
    if (exclusive && opt === exclusive && !chosen.includes(opt)) {
      setOtherPicked(false);
      setOtherText("");
      return onChange([opt]);
    }
    const base = opt === exclusive ? chosen : withoutExclusive;
    const next = chosen.includes(opt) ? base.filter((s) => s !== opt) : [...base, opt];
    onChange(otherOn && shownText && opt !== exclusive ? [...next, shownText] : next);
  };

  const toggleOther = (on: boolean) => {
    if (disabled) return;
    setOtherPicked(on);
    if (!multiple) return onChange(on ? shownText : undefined);
    onChange(on && shownText ? [...withoutExclusive, shownText] : withoutExclusive);
  };

  const typeOther = (text: string) => {
    setOtherText(text);
    setOtherPicked(true);
    if (!multiple) return onChange(text);
    onChange(text ? [...withoutExclusive, text] : withoutExclusive);
  };

  const low = multiple ? config.min_selected ?? null : null;
  const high = multiple ? config.max_selected ?? null : null;
  const hint =
    low && high && low === high
      ? t("pickExactly", { count: low })
      : low && high
        ? t("pickBetween", { min: low, max: high })
        : low
          ? t("pickAtLeast", { count: low })
          : high
            ? t("pickAtMost", { count: high })
            : null;

  return (
    <div role={multiple ? "group" : "radiogroup"} className="flex flex-col gap-2" {...naming}>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {options.map((opt, i) => (
        <label key={opt} className={optionCls}>
          <input
            type={multiple ? "checkbox" : "radio"}
            name={`field-${field.id}`}
            value={opt}
            checked={multiple ? chosen.includes(opt) : !otherOn && picked[0] === opt}
            onChange={() => pickOption(opt)}
            disabled={disabled}
            className={boxCls}
          />
          {optionImage(i) && (
            <img src={optionImage(i)!} alt="" className="h-12 w-12 rounded-md object-cover border border-border" />
          )}
          {opt}
        </label>
      ))}
      {allowOther && (
        <div className="flex items-center gap-3 flex-wrap">
          <label className={optionCls}>
            <input
              type={multiple ? "checkbox" : "radio"}
              name={`field-${field.id}`}
              checked={otherOn}
              onChange={(e) => toggleOther(multiple ? e.target.checked : true)}
              disabled={disabled}
              className={boxCls}
            />
            {t("other")}
          </label>
          <input
            type="text"
            dir={shownText.trim() ? "auto" : undefined}
            value={shownText}
            maxLength={MAX_OTHER_LENGTH}
            onChange={(e) => typeOther(e.target.value)}
            onFocus={() => !otherOn && toggleOther(true)}
            disabled={disabled}
            placeholder={t("otherPlaceholder")}
            aria-label={t("otherPlaceholder")}
            className={`${inputCls} flex-1 min-w-40 max-w-md`}
          />
        </div>
      )}
    </div>
  );
}

// ── dates without a year, or with a time (T2.10.7) ─────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");

/** A date as its question asks for it: with or without the year, with or without the time. */
export function DateAnswer({ field, value, onChange, disabled, naming }: AnswerProps) {
  const config = field.config ?? {};
  const withYear = config.include_year ?? true;
  const withTime = !!config.include_time;
  const text = typeof value === "string" ? value : "";
  if (withYear) {
    return (
      <input
        type={withTime ? "datetime-local" : "date"}
        value={text}
        onChange={(e) => onChange(e.target.value || undefined)}
        disabled={disabled}
        className={`${inputCls} max-w-xs`}
        {...naming}
      />
    );
  }
  return <DayMonthInput value={text} withTime={withTime} onChange={onChange} disabled={disabled} naming={naming} />;
}

function DayMonthInput({
  value,
  withTime,
  onChange,
  disabled,
  naming,
}: {
  value: string;
  withTime: boolean;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  naming?: Naming;
}) {
  const t = useTranslations("forms");
  const locale = useLocale();
  const stored = value.match(/^--(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?$/);
  // what was picked so far: an answer is only sent once it is whole
  const [draft, setDraft] = useState({ month: "", day: "", time: "" });
  const month = stored ? String(Number(stored[1])) : draft.month;
  const day = stored ? String(Number(stored[2])) : draft.day;
  const time = stored?.[3] ?? draft.time;
  const monthNames = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
    return Array.from({ length: 12 }, (_, i) => format.format(new Date(Date.UTC(2000, i, 1))));
  }, [locale]);
  // 29 February is a day of the year too
  const days = month ? new Date(Date.UTC(2000, Number(month), 0)).getUTCDate() : 31;

  const set = (next: { month?: string; day?: string; time?: string }) => {
    const merged = { month, day, time, ...next };
    setDraft(merged);
    const whole = merged.month && merged.day && Number(merged.day) <= new Date(Date.UTC(2000, Number(merged.month), 0)).getUTCDate();
    if (whole && (!withTime || merged.time)) {
      onChange(`--${pad(Number(merged.month))}-${pad(Number(merged.day))}${withTime ? `T${merged.time}` : ""}`);
    } else {
      onChange(undefined);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" {...naming}>
      <select value={day} onChange={(e) => set({ day: e.target.value })} disabled={disabled} aria-label={t("day")} className={`${inputCls} w-24`}>
        <option value="">{t("day")}</option>
        {Array.from({ length: days }, (_, i) => i + 1).map((d) => (
          <option key={d} value={String(d)}>
            {d}
          </option>
        ))}
      </select>
      <select value={month} onChange={(e) => set({ month: e.target.value })} disabled={disabled} aria-label={t("month")} className={`${inputCls} w-40`}>
        <option value="">{t("month")}</option>
        {monthNames.map((name, i) => (
          <option key={name} value={String(i + 1)}>
            {name}
          </option>
        ))}
      </select>
      {withTime && (
        <input
          type="time"
          dir="ltr"
          value={time}
          onChange={(e) => set({ time: e.target.value })}
          disabled={disabled}
          aria-label={t("time")}
          className={`${inputCls} w-36`}
        />
      )}
    </div>
  );
}

// ── durations (T2.10.7) ────────────────────────────────────────────────────────

/** How long something took: hours, minutes and seconds, sent as HH:MM:SS. */
export function DurationAnswer({ value, onChange, disabled, naming }: AnswerProps) {
  const t = useTranslations("forms");
  const stored = typeof value === "string" ? plainDigits(value).match(/^(\d{1,3}):(\d{2}):(\d{2})$/) : null;
  const parts = stored ? [stored[1], stored[2], stored[3]].map((p) => String(Number(p))) : ["", "", ""];
  const set = (i: number, raw: string) => {
    const next = [...parts];
    next[i] = plainDigits(raw).replace(/\D/g, "").slice(0, i === 0 ? 3 : 2);
    if (next.every((p) => p === "")) return onChange(undefined);
    const [h, m, s] = next.map((p) => Number(p || 0));
    onChange(`${pad(h)}:${pad(Math.min(m, 59))}:${pad(Math.min(s, 59))}`);
  };
  const labels = [t("hours"), t("minutes"), t("seconds")];
  return (
    <div className="flex items-end gap-2" role="group" dir="ltr" {...naming}>
      {labels.map((label, i) => (
        <label key={label} className="flex flex-col gap-1 text-xs text-muted-foreground">
          {label}
          <input
            type="text"
            inputMode="numeric"
            value={parts[i]}
            placeholder="0"
            onChange={(e) => set(i, e.target.value)}
            disabled={disabled}
            className={`${inputCls} w-20 text-center tabular-nums`}
          />
        </label>
      ))}
    </div>
  );
}

// ── several files (T2.10.6) ────────────────────────────────────────────────────

/** Up to the question's number of files, each uploaded on its own. */
export function FilesAnswer({ field, value, onChange, disabled }: AnswerProps) {
  const t = useTranslations("forms");
  const most = field.config?.max_files ?? 1;
  const items: FileAnswer[] = Array.isArray(value) ? value.filter(isFileAnswer) : isFileAnswer(value) ? [value] : [];
  const replace = (i: number, next: FileAnswer | null) => {
    const list = [...items];
    if (next) list[i] = next;
    else list.splice(i, 1);
    onChange(list.length ? list : undefined);
  };
  return (
    <div className="flex flex-col gap-2">
      {items.map((item, i) => (
        <FileAnswerInput key={item.file_id} fieldId={field.id} value={item} onChange={(next) => replace(i, next)} disabled={disabled} />
      ))}
      {items.length < most && !disabled && (
        <FileAnswerInput
          key={`new-${items.length}`}
          fieldId={field.id}
          value={null}
          onChange={(next) => next && onChange([...items, next])}
        />
      )}
      <p className="text-xs text-muted-foreground">{t("filesOf", { count: items.length, max: most })}</p>
    </div>
  );
}
