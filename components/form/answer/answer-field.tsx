"use client";

import type { FormFieldRead } from "@/dto/form/form";
import { rankedCount, splitChoices } from "@/dto/form/form-field";
import { NOT_APPLICABLE, pointRange, type QuestionConfig } from "@/dto/form/question-config";
import { useMedia } from "@/components/form/media/media-context";
import { currencyDecimals } from "@/utils/form/currency";
import { plainDigits } from "@/utils/form/digits";
import FileAnswerInput from "./file-answer-input";
import { ChoiceAnswer, DateAnswer, DurationAnswer, FilesAnswer } from "./more-answers";
import RankingList from "./ranking-list";
import LookupAnswer from "./lookup-answer";
import { ratingIcon } from "@/components/form/rating-icon";
import { useTranslations } from "next-intl";

interface Props {
  field: FormFieldRead;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  /** The element holding the question's text, which names its inputs. */
  labelId?: string;
  /** The element saying what's wrong with the answer, when something is. */
  errorId?: string;
}

// What ties an input to its question for screen readers.
interface Naming {
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

// A radio or checkbox laid invisibly over its whole box: clicking anywhere
// on the box (or the input itself) picks it, and it stays a real input for
// keyboards and screen readers.
const COVER_INPUT = "absolute inset-0 h-full w-full cursor-pointer opacity-0 m-0 disabled:cursor-not-allowed";

// On touch screens inputs are 16px, as iPhones zoom in on anything smaller,
// and targets are finger-sized.
const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:text-base";
const optionCls = "flex items-center gap-3 cursor-pointer text-sm text-foreground pointer-coarse:min-h-11";
const boxCls = "h-4 w-4 shrink-0 accent-primary pointer-coarse:h-5 pointer-coarse:w-5";

// Text is written in the direction of its first letter; an empty box keeps
// the question's.
const typedDir = (value: unknown) => (typeof value === "string" && value.trim() ? "auto" : undefined);

function asList(value: unknown, options?: string[] | null): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value) return splitChoices(value, options);
  return [];
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

// A number input that hands over a number, or undefined while it's empty.
function NumberInput({
  value,
  onChange,
  disabled,
  config,
  step,
  prefix,
  suffix,
  naming,
}: {
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  config: QuestionConfig;
  step: number | "any";
  prefix?: string;
  suffix?: string | null;
  naming?: Naming;
}) {
  const current = asNumber(value);
  return (
    <div className="flex items-center gap-2 max-w-xs">
      {prefix && <span className="text-sm text-muted-foreground">{prefix}</span>}
      <input
        type="number"
        inputMode="decimal"
        dir="ltr"
        value={current ?? ""}
        min={config.min ?? undefined}
        max={config.max ?? undefined}
        step={step}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
        disabled={disabled}
        className={inputCls}
        {...naming}
      />
      {suffix && <span className="text-sm text-muted-foreground">{suffix}</span>}
    </div>
  );
}

// A row of points to pick one of (scale, NPS).
function PointPicker({
  field,
  value,
  onChange,
  disabled,
  lowLabel,
  highLabel,
  naming,
}: {
  field: FormFieldRead;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  lowLabel?: string | null;
  highLabel?: string | null;
  naming?: Naming;
}) {
  const t = useTranslations("forms");
  const [from, to] = pointRange(field.type, field.config);
  const selected = value === NOT_APPLICABLE ? NOT_APPLICABLE : asNumber(value);
  const points = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" className="flex items-center gap-1.5 flex-wrap" {...naming}>
        {points.map((n) => (
          <label
            key={n}
            className={[
              "relative h-9 min-w-9 px-2 pointer-coarse:h-11 pointer-coarse:min-w-11 inline-flex items-center justify-center rounded-md border text-sm cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-primary",
              selected === n
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-background text-foreground border-border hover:bg-accent hover:text-accent-foreground",
              disabled ? "opacity-60 cursor-not-allowed" : "",
            ].join(" ")}
          >
            <input
              type="radio"
              name={`field-${field.id}`}
              value={n}
              checked={selected === n}
              onChange={() => onChange(n)}
              disabled={disabled}
              className={COVER_INPUT}
            />
            {n}
          </label>
        ))}
        {field.type === "scale" && field.config?.allow_na && (
          <label
            className={[
              "relative h-9 px-3 pointer-coarse:h-11 inline-flex items-center justify-center rounded-md border text-sm cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-primary",
              selected === NOT_APPLICABLE
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-background text-foreground border-border hover:bg-accent hover:text-accent-foreground",
              disabled ? "opacity-60 cursor-not-allowed" : "",
            ].join(" ")}
          >
            <input
              type="radio"
              name={`field-${field.id}`}
              value={NOT_APPLICABLE}
              checked={selected === NOT_APPLICABLE}
              onChange={() => onChange(NOT_APPLICABLE)}
              disabled={disabled}
              className={COVER_INPUT}
            />
            {t("notApplicable")}
          </label>
        )}
      </div>
      {(lowLabel || highLabel) && (
        <div className="flex justify-between gap-4 text-xs text-muted-foreground">
          <span>{lowLabel}</span>
          <span className="text-end">{highLabel}</span>
        </div>
      )}
    </div>
  );
}

function Grid({
  field,
  value,
  onChange,
  disabled,
  naming,
}: {
  field: FormFieldRead;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  naming?: Naming;
}) {
  // shuffled rows come as row_order, for showing only
  const rows = field.config?.row_order ?? field.config?.rows ?? [];
  const columns = field.config?.columns ?? [];
  const multiple = field.type === "checkbox_grid";
  const answers = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  // one response per column: a column another row took can't be picked here
  const takenBy = new Map<string, string>();
  if (field.config?.one_per_column) {
    for (const row of rows) for (const c of asList(answers[row], columns)) takenBy.set(c, row);
  }

  const pick = (row: string, column: string) => {
    if (disabled) return;
    const next = { ...answers };
    if (multiple) {
      const had = asList(answers[row], columns);
      const list = had.includes(column) ? had.filter((c) => c !== column) : [...had, column];
      if (list.length) next[row] = list;
      else delete next[row];
    } else {
      next[row] = column;
    }
    onChange(Object.keys(next).length ? next : undefined);
  };

  return (
    <div role="group" className="overflow-x-auto -mx-1 px-1" {...naming}>
      <table className="min-w-full text-sm border-separate border-spacing-y-1">
        <thead>
          <tr>
            <th className="sticky start-0 bg-card" />
            {columns.map((c) => (
              <th key={c} scope="col" className="px-2 pb-1 text-xs font-normal text-muted-foreground text-center align-bottom min-w-16">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const picked = multiple ? asList(answers[row], columns) : [String(answers[row] ?? "")];
            return (
              <tr key={row} className="bg-muted/30">
                <th scope="row" className="sticky start-0 bg-card px-2 py-2 text-start font-normal text-foreground min-w-32">
                  {row}
                </th>
                {columns.map((c) => (
                  <td key={c} className="text-center">
                    <label className="flex items-center justify-center px-2 py-2 cursor-pointer pointer-coarse:min-h-11 pointer-coarse:min-w-11">
                      <input
                        type={multiple ? "checkbox" : "radio"}
                        name={`field-${field.id}-${row}`}
                        checked={picked.includes(c)}
                        onChange={() => pick(row, c)}
                        disabled={disabled || (takenBy.has(c) && takenBy.get(c) !== row)}
                        aria-label={`${row}: ${c}`}
                        className={boxCls}
                      />
                    </label>
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function AnswerField({ field, value, onChange, disabled, labelId, errorId }: Props) {
  const tc = useTranslations("common");
  const t = useTranslations("forms");
  const media = useMedia();
  const config = field.config ?? {};
  const optionImage = (i: number) => media.url(config.option_images?.[i]?.file_id);
  const naming: Naming = {
    "aria-labelledby": labelId,
    "aria-describedby": errorId,
    "aria-invalid": errorId ? true : undefined,
  };

  switch (field.type) {
    case "single_choice":
    case "multi_choice":
      if (field.type === "multi_choice" || config.allow_other) {
        // with "Other", or checkboxes with how many to pick (T2.10.2, T2.10.3)
        return (
          <ChoiceAnswer field={field} value={value} onChange={onChange} disabled={disabled} naming={naming} optionImage={optionImage} />
        );
      }
    // falls through: a plain single choice is a radio list like yes/no
    case "boolean": {
      const options =
        field.type === "boolean" ? ["true", "false"] : field.options ?? [];
      const labels: Record<string, string> =
        field.type === "boolean" ? { true: tc("yes"), false: tc("no") } : {};
      const selected = value == null ? "" : String(value);
      return (
        <div role="radiogroup" className="flex flex-col gap-2" {...naming}>
          {options.map((opt, i) => (
            <label
              key={opt}
              className={optionCls}
            >
              <input
                type="radio"
                name={`field-${field.id}`}
                value={opt}
                checked={selected === opt}
                onChange={() => onChange(opt)}
                disabled={disabled}
                className={boxCls}
              />
              {optionImage(i) && (
                <img src={optionImage(i)!} alt="" className="h-12 w-12 rounded-md object-cover border border-border" />
              )}
              {labels[opt] ?? opt}
            </label>
          ))}
        </div>
      );
    }
    case "dropdown": {
      const options = field.options ?? [];
      return (
        <select
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value || undefined)}
          disabled={disabled}
          className={`${inputCls} max-w-md`}
          {...naming}
        >
          <option value="">{t("choose")}</option>
          {options.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      );
    }
    case "image_choice": {
      const options = field.options ?? [];
      const multiple = !!config.multiple;
      const selected = multiple ? asList(value, options) : [typeof value === "string" ? value : ""];
      const pick = (opt: string) => {
        if (disabled) return;
        if (!multiple) return onChange(opt);
        const next = selected.includes(opt) ? selected.filter((s) => s !== opt) : [...selected, opt];
        onChange(next);
      };
      return (
        <div
          role={multiple ? "group" : "radiogroup"}
          className="grid grid-cols-2 sm:grid-cols-3 gap-3"
          {...naming}
        >
          {options.map((opt, i) => {
            const on = selected.includes(opt);
            const src = optionImage(i);
            return (
              <label
                key={opt}
                className={[
                  "relative flex flex-col rounded-lg border overflow-hidden cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-primary",
                  on ? "border-primary ring-2 ring-primary" : "border-border hover:bg-accent",
                  disabled ? "opacity-60 cursor-not-allowed" : "",
                ].join(" ")}
              >
                <input
                  type={multiple ? "checkbox" : "radio"}
                  name={`field-${field.id}`}
                  checked={on}
                  onChange={() => pick(opt)}
                  disabled={disabled}
                  className={COVER_INPUT}
                />
                <span className="aspect-square bg-muted/40 flex items-center justify-center">
                  {src ? (
                    <img src={src} alt={config.option_images?.[i]?.alt ?? opt} className="h-full w-full object-cover" />
                  ) : (
                    <span className="text-xs text-muted-foreground">{opt}</span>
                  )}
                </span>
                <span className="px-2 py-1.5 text-sm text-foreground">{opt}</span>
              </label>
            );
          })}
        </div>
      );
    }
    case "text":
      // unchanged by E2.1: short answers keep their small text box
      return (
        <textarea
          rows={3}
          dir={typedDir(value)}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className={inputCls}
          {...naming}
        />
      );
    case "long_text":
      return (
        <textarea
          rows={6}
          dir={typedDir(value)}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          maxLength={config.max_length ?? 20000}
          className={`${inputCls} resize-y`}
          {...naming}
        />
      );
    case "date":
      if (config.include_year === false || config.include_time) {
        return <DateAnswer field={field} value={value} onChange={onChange} disabled={disabled} naming={naming} />;
      }
      return (
        <input
          type="date"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className={inputCls}
          {...naming}
        />
      );
    case "time":
      if (config.mode === "duration") {
        return <DurationAnswer field={field} value={value} onChange={onChange} disabled={disabled} naming={naming} />;
      }
      return (
        <input
          type="time"
          dir="ltr"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value || undefined)}
          disabled={disabled}
          className={`${inputCls} max-w-40`}
          {...naming}
        />
      );
    case "email":
      return (
        <input
          type="email"
          dir="ltr"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className={inputCls}
          {...naming}
        />
      );
    case "phone_number":
      return (
        <input
          type="tel"
          dir="ltr"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(plainDigits(e.target.value))}
          disabled={disabled}
          className={inputCls}
          {...naming}
        />
      );
    case "number":
      return (
        <NumberInput
          value={value}
          onChange={onChange}
          disabled={disabled}
          config={config}
          step={config.integer_only ? 1 : "any"}
          suffix={config.unit}
          naming={naming}
        />
      );
    case "currency":
      return (
        <NumberInput
          value={value}
          onChange={onChange}
          disabled={disabled}
          config={{ ...config, min: config.min ?? 0 }}
          step={10 ** -currencyDecimals(config.currency, config.decimals)}
          prefix={config.currency ?? "USD"}
          naming={naming}
        />
      );
    case "slider": {
      const min = config.min ?? 0;
      const max = config.max ?? 100;
      const current = asNumber(value);
      return (
        <div className="flex flex-col gap-1 max-w-md">
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={min}
              max={max}
              step={config.step ?? 1}
              value={current ?? min}
              onChange={(e) => onChange(Number(e.target.value))}
              // an untouched slider rests at its minimum: picking that very
              // point changes nothing for the browser, but it is an answer
              onPointerUp={(e) => {
                if (current == null) onChange(Number(e.currentTarget.value));
              }}
              onKeyUp={(e) => {
                if (current == null && e.key !== "Tab") onChange(Number(e.currentTarget.value));
              }}
              disabled={disabled}
              aria-valuetext={current == null ? t("notAnswered") : String(current)}
              className="flex-1 accent-primary pointer-coarse:min-h-11"
              {...naming}
            />
            <span className="w-14 text-end text-sm text-foreground tabular-nums">{current ?? "—"}</span>
          </div>
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>{config.low_label || min}</span>
            <span>{config.high_label || max}</span>
          </div>
        </div>
      );
    }
    case "scale": {
      const labels = field.options ?? ["", ""];
      return (
        <PointPicker
          field={field}
          value={value}
          onChange={onChange}
          disabled={disabled}
          lowLabel={labels[0]}
          highLabel={labels[1]}
          naming={naming}
        />
      );
    }
    case "nps":
      return (
        <PointPicker
          field={field}
          value={value}
          onChange={onChange}
          disabled={disabled}
          lowLabel={config.low_label || t("npsLow")}
          highLabel={config.high_label || t("npsHigh")}
          naming={naming}
        />
      );
    case "rating": {
      const [, levels] = pointRange("rating", config);
      const current = asNumber(value) ?? 0;
      const Icon = ratingIcon(config.icon);
      return (
        <div role="radiogroup" className="flex items-center gap-1 flex-wrap" {...naming}>
          {Array.from({ length: levels }, (_, i) => i + 1).map((n) => (
            <label
              key={n}
              className={[
                "relative inline-flex rounded focus-within:ring-2 focus-within:ring-primary",
                disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
              ].join(" ")}
            >
              <input
                type="radio"
                name={`field-${field.id}`}
                value={n}
                checked={current === n}
                onChange={() => onChange(n)}
                disabled={disabled}
                aria-label={config.icon && config.icon !== "star" ? t("ratingLevel", { count: n, max: levels }) : t("stars", { count: n })}
                className={COVER_INPUT}
              />
              <Icon
                className={[
                  "h-8 w-8 pointer-coarse:h-10 pointer-coarse:w-10 transition-colors",
                  n <= current ? "fill-primary text-primary" : "text-muted-foreground hover:text-primary",
                ].join(" ")}
              />
            </label>
          ))}
        </div>
      );
    }
    case "likert":
    case "choice_grid":
    case "checkbox_grid":
      return <Grid field={field} value={value} onChange={onChange} disabled={disabled} naming={naming} />;
    case "lookup":
      // a country, city, branch or list item (T2.10.10)
      return <LookupAnswer field={field} value={value} onChange={onChange} disabled={disabled} naming={naming} />;
    case "ranking":
      // the options in order (T2.10.9)
      return (
        <RankingList
          options={field.options ?? []}
          ranked={Array.isArray(value) ? value.map(String) : []}
          count={rankedCount(field.options, config)}
          onChange={(ranked) => onChange(ranked.length ? ranked : undefined)}
          disabled={disabled}
          naming={naming}
        />
      );
    case "file":
      // uploads the file; the answer is {file_id, name, content_type, size},
      // or a list of them when the question takes several (T2.10.6)
      if ((config.max_files ?? 1) > 1) {
        return <FilesAnswer field={field} value={value} onChange={onChange} disabled={disabled} />;
      }
      return <FileAnswerInput fieldId={field.id} value={value} onChange={onChange} disabled={disabled} />;
    case "heading":
    case "paragraph":
    case "image":
    case "video":
      // display blocks are rendered by QuestionCard; nothing to answer
      return null;
    default:
      return (
        <input
          type="text"
          dir={typedDir(value)}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className={inputCls}
          {...naming}
        />
      );
  }
}
