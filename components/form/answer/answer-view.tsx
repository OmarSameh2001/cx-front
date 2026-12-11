"use client";

import { useLocale, useTranslations } from "next-intl";

import FileAnswerView from "@/components/file/file-answer-view";
import { useMedia } from "@/components/form/media/media-context";
import { isFileAnswer } from "@/dto/file/file";
import { isGridType, splitChoices } from "@/dto/form/form-field";
import { NOT_APPLICABLE, npsGroup, pointRange, type QuestionConfig } from "@/dto/form/question-config";
import { ratingIcon } from "@/components/form/rating-icon";
import { formatLocale } from "@/i18n/dynamic";
import { formatDateTime } from "@/utils/helper/dates";
import { currencyDecimals } from "@/utils/form/currency";

interface Props {
  type: string;
  config?: QuestionConfig | null;
  options?: string[] | null;
  answer: unknown;
  /** a picker's answer: the name its code stands for (T2.10.10) */
  label?: string | null;
}

// A day of the year (--MM-DD) or a date with its time, in the reader's language.
function readableDate(value: string, locale: string): string | null {
  const dayMonth = value.match(/^--(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?$/);
  if (dayMonth) {
    const day = new Date(Date.UTC(2000, Number(dayMonth[1]) - 1, Number(dayMonth[2])));
    const text = new Intl.DateTimeFormat(formatLocale(locale), { day: "numeric", month: "long", timeZone: "UTC" }).format(day);
    return dayMonth[3] ? `${text} ${dayMonth[3]}` : text;
  }
  const withTime = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/);
  if (withTime) {
    const at = new Date(`${withTime[1]}T00:00:00Z`);
    if (Number.isNaN(at.getTime())) return null;
    const text = formatDateTime(at, locale, { dateStyle: "medium", timeZone: "UTC" });
    return `${text} ${withTime[2]}`;
  }
  return null;
}

function list(value: unknown, options?: string[] | null): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value) return splitChoices(value, options);
  return [];
}

// A finished answer, read the way its question type means it: a grid row by
// row, an NPS score with its group, stars as stars, pictures as pictures.
export default function AnswerView({ type, config, options, answer, label }: Props) {
  const t = useTranslations("submissions");
  const tc = useTranslations("common");
  const media = useMedia();
  const locale = useLocale();

  if (answer == null || answer === "" || (Array.isArray(answer) && answer.length === 0)) {
    return <span className="text-foreground">—</span>;
  }
  if (type === "file" && isFileAnswer(answer)) return <FileAnswerView answer={answer} />;
  if (type === "file" && Array.isArray(answer)) {
    // several files (T2.10.6)
    return (
      <span className="flex flex-col gap-2 w-full">
        {answer.filter(isFileAnswer).map((file) => (
          <FileAnswerView key={file.file_id} answer={file} />
        ))}
      </span>
    );
  }
  if ((type === "single_choice" || type === "multi_choice") && config?.allow_other && !config.option_images) {
    // an answer that isn't an option is the respondent's own "Other" text (T2.10.2)
    const known = new Set(options ?? []);
    const picked = type === "single_choice" && typeof answer === "string" ? [answer] : list(answer, options);
    return (
      <span dir="auto" className="text-foreground">
        {picked.map((p) => (known.has(p) ? p : t("otherAnswer", { text: p }))).join(", ")}
      </span>
    );
  }
  if (type === "lookup" && typeof answer === "string") {
    return <span dir="auto" className="text-foreground">{label ?? answer}</span>;
  }
  if (type === "ranking" && Array.isArray(answer)) {
    // first to last (T2.10.9)
    return (
      <ol className="flex flex-col gap-0.5 text-sm text-foreground">
        {answer.map((option, i) => (
          <li key={String(option)} className="flex gap-2">
            <span className="w-5 text-end text-muted-foreground tabular-nums">{i + 1}.</span>
            <bdi>{String(option)}</bdi>
          </li>
        ))}
      </ol>
    );
  }
  if (type === "date" && typeof answer === "string") {
    const text = readableDate(answer, locale);
    if (text) return <span className="text-foreground">{text}</span>;
  }
  if (type === "time" && typeof answer === "string") {
    return <span dir="ltr" className="text-foreground tabular-nums">{answer}</span>;
  }

  if (isGridType(type) && typeof answer === "object" && !Array.isArray(answer)) {
    const answers = answer as Record<string, unknown>;
    const rows = config?.rows ?? Object.keys(answers);
    return (
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {rows.map((row) => (
          <div key={row} className="contents">
            <dt dir="auto" className="text-muted-foreground">{row}</dt>
            <dd dir="auto" className="text-foreground">{list(answers[row], config?.columns).join(", ") || "—"}</dd>
          </div>
        ))}
      </dl>
    );
  }

  if (type === "boolean") {
    const text = String(answer).trim().toLowerCase();
    if (text === "true" || text === "false") {
      return <span className="text-foreground">{text === "true" ? tc("yes") : tc("no")}</span>;
    }
  }

  if (type === "scale" && answer === NOT_APPLICABLE) {
    return <span className="text-foreground">{t("notApplicable")}</span>;
  }

  if (type === "nps") {
    const point = Number(answer);
    if (Number.isFinite(point)) {
      const group = npsGroup(point);
      return (
        <span className="inline-flex items-center gap-2 text-foreground">
          {point}
          <span className="text-xs px-2 py-0.5 rounded-full border border-border bg-muted text-muted-foreground">
            {t(`nps.${group}`)}
          </span>
        </span>
      );
    }
  }

  if (type === "rating") {
    const [, levels] = pointRange("rating", config);
    const point = Number(answer);
    const Icon = ratingIcon(config?.icon);
    if (Number.isFinite(point)) {
      return (
        <span className="inline-flex items-center gap-1" aria-label={t("starsOf", { value: point, max: levels })}>
          {Array.from({ length: levels }, (_, i) => (
            <Icon
              key={i}
              aria-hidden="true"
              className={["h-4 w-4", i < point ? "fill-primary text-primary" : "text-muted-foreground"].join(" ")}
            />
          ))}
        </span>
      );
    }
  }

  if (type === "currency") {
    return (
      <span className="text-foreground" dir="ltr">
        {config?.currency ?? ""}{" "}
        {typeof answer === "number" ? answer.toFixed(currencyDecimals(config?.currency, config?.decimals)) : String(answer)}
      </span>
    );
  }

  if (type === "number" && config?.unit) {
    return (
      <span className="text-foreground">
        {String(answer)} {config.unit}
      </span>
    );
  }

  if (type === "image_choice" || ((type === "single_choice" || type === "multi_choice") && config?.option_images)) {
    // one picture: its text is the answer, commas and all
    const picked = type === "image_choice" && typeof answer === "string" && !config?.multiple ? [answer] : list(answer, options);
    return (
      <span className="flex flex-wrap gap-2">
        {picked.map((choice) => {
          const index = (options ?? []).indexOf(choice);
          const src = index >= 0 ? media.url(config?.option_images?.[index]?.file_id) : null;
          return (
            <span key={choice} className="inline-flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm text-foreground">
              {src && <img src={src} alt="" className="h-8 w-8 rounded object-cover" />}
              {choice}
            </span>
          );
        })}
      </span>
    );
  }

  if (type === "long_text") {
    return <span dir="auto" className="text-foreground whitespace-pre-line">{String(answer)}</span>;
  }

  // phone numbers and addresses read left to right in any page
  if (type === "phone_number" || type === "email") {
    return <span dir="ltr" className="text-foreground">{String(answer)}</span>;
  }
  if (isFileAnswer(answer)) return <span dir="auto" className="text-foreground">{answer.name}</span>;
  if (Array.isArray(answer)) return <span dir="auto" className="text-foreground">{answer.join(", ")}</span>;
  return <span dir="auto" className="text-foreground">{String(answer)}</span>;
}
