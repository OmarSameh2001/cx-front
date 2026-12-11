import type { Rule } from "@/utils/rules/engine";
// Per-type question settings, stored in a question's `config` (cx-api
// modules/forms/dto.py: QUESTION_CONFIG_SCHEMAS is the source of truth).
// The API serves every config with its defaults filled in; the builder only
// needs the defaults below for questions it creates.

export interface MediaRef {
  file_id: number;
  alt?: string | null;
}

// Response validation on short and long answers (T2.10.1), as Google Forms
// has it. Long answers take only "length" and "regex".
export type NumberRule = "gt" | "gte" | "lt" | "lte" | "eq" | "ne" | "between" | "not_between" | "is_number" | "whole";
export type TextRule = "contains" | "not_contains" | "email" | "url";
export type LengthRule = "min" | "max";
export type PatternRule = "contains" | "not_contains" | "matches" | "not_matches";
export type AnswerValidation =
  | { kind: "number"; op: NumberRule; value?: number | null; value2?: number | null; message?: string | null }
  | { kind: "text"; op: TextRule; value?: string | null; message?: string | null }
  | { kind: "length"; op: LengthRule; value: number; message?: string | null }
  | { kind: "regex"; op: PatternRule; value: string; message?: string | null };
export type ValidationKind = AnswerValidation["kind"];
export const VALIDATION_RULES: Record<ValidationKind, readonly string[]> = {
  number: ["gt", "gte", "lt", "lte", "eq", "ne", "between", "not_between", "is_number", "whole"],
  text: ["contains", "not_contains", "email", "url"],
  length: ["min", "max"],
  regex: ["contains", "not_contains", "matches", "not_matches"],
};
export const MAX_PATTERN_LENGTH = 200;
export const MAX_VALIDATION_MESSAGE = 200;
// what an "Other" answer reads as in rules and results (T2.10.2)
export const OTHER = "__other__";
export const MAX_OTHER_LENGTH = 500;
export const MAX_FILES_CHOICES = [1, 5, 10] as const;
export const MAX_RANKING_OPTIONS = 20;
export const LOOKUP_SOURCES = ["country", "city", "branch", "list"] as const;
export type LookupSource = (typeof LOOKUP_SOURCES)[number];
// the countries whose cities the app knows (cx-api common/data/places/cities.json)
export const COUNTRIES_WITH_CITIES = ["EG", "SA", "AE", "OM", "KW", "QA", "BH", "JO"] as const;
/** An answer a picker offers: what is stored, and what is shown. */
export interface LookupOption {
  code: string;
  label: string;
}
export const RATING_ICONS = ["star", "heart", "thumb"] as const;
export type RatingIcon = (typeof RATING_ICONS)[number];

export interface QuestionConfig {
  // the question is required only while this rule holds (T2.11.14); read
  // like a show/hide rule, and unused while the question is always required
  required_if?: Rule | null;
  // a picture shown with the question (file questions call it image_ref)
  image?: MediaRef | null;
  image_ref?: MediaRef | null;
  // choices: one picture per option, by position
  option_images?: (MediaRef | null)[] | null;
  // image choice: pick several
  multiple?: boolean;
  // single and multiple choice: an "Other" choice with the respondent's own text
  allow_other?: boolean;
  // choices and dropdowns: a new option order per attempt, for this question
  shuffle_options?: boolean;
  // multiple choice and image choice with several: how many to pick
  // multiple choice: an option ("None of the above") that is picked on its own (T2.11.9)
  exclusive_option?: string | null;
  min_selected?: number | null;
  max_selected?: number | null;
  // short and long answers
  validation?: AnswerValidation | null;
  // ranking: put only the first N in order; none: all of them
  top_n?: number | null;
  // picker (T2.10.10): what it offers; a list's id; a city picker's country,
  // fixed or from an earlier country question; a branch answer as the subject
  source?: LookupSource;
  list_id?: number | null;
  country?: string | null;
  country_key?: string | null;
  sets_subject?: boolean;
  // scale, number, currency, slider
  min?: number | null;
  max?: number | null;
  allow_na?: boolean;
  step?: number;
  integer_only?: boolean;
  unit?: string | null;
  currency?: Currency;
  // currency: decimal places an amount may have; null: the currency's own (3 for OMR, else 2)
  decimals?: number | null;
  // nps, slider
  low_label?: string | null;
  high_label?: string | null;
  // rating
  levels?: number;
  icon?: RatingIcon;
  // long answer
  max_length?: number | null;
  // grids
  rows?: string[];
  columns?: string[];
  shuffle_rows?: boolean;
  // sent to respondents only: the rows in the order this attempt shows them
  // (rules still read `rows` in the form's order)
  row_order?: string[];
  // choice and checkbox grids: no two rows on the same column
  one_per_column?: boolean;
  // date: without the year (--MM-DD) or with the time (…THH:MM)
  include_year?: boolean;
  include_time?: boolean;
  // time: a time of day (HH:MM) or a duration (HH:MM:SS)
  mode?: "time_of_day" | "duration";
  // video block
  url?: string;
  // file questions' upload limits (managed by their own editor)
  max_mb?: number | null;
  allowed_types?: string[] | null;
  // how many files one answer holds; above 1 the answer is a list
  max_files?: (typeof MAX_FILES_CHOICES)[number];
}

export const CURRENCIES = ["SAR", "EGP", "AED", "USD", "OMR"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const SCALE_MAX = { min: 2, max: 10 };
export const RATING_LEVELS = { min: 3, max: 10 };
export const MAX_GRID_ROWS = 50;
export const MAX_GRID_COLUMNS = 10;
export const MAX_LONG_TEXT_LENGTH = 20000;
// a scale answer that isn't a point
export const NOT_APPLICABLE = "na";
export const DEFAULT_LIKERT_COLUMN_KEYS = [
  "stronglyDisagree",
  "disagree",
  "neutral",
  "agree",
  "stronglyAgree",
] as const;

export interface FormTheme {
  cover?: MediaRef | null;
  background_image?: MediaRef | null;
  primary_color?: string | null;
  background_color?: string | null;
}

export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

// Links to a form's pictures, by file id (FormRead.media and friends).
export type MediaLinks = Record<string, string>;

/** NPS group of a 0–10 answer, as the backend's results summary counts it. */
export function npsGroup(point: number): "promoter" | "passive" | "detractor" {
  return point >= 9 ? "promoter" : point >= 7 ? "passive" : "detractor";
}

/** The lowest and highest point of a scale, NPS or rating question. */
export function pointRange(type: string, config: QuestionConfig | null | undefined): [number, number] {
  if (type === "nps") return [0, 10];
  if (type === "rating") return [1, config?.levels ?? 5];
  return [config?.min ?? 1, config?.max ?? 5];
}

/** The YouTube or Vimeo player URL for a video block's link, or null. */
export function videoEmbedUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.replace(/^www\./, "");
  const id = /^[\w-]{6,20}$/;
  if (host === "youtube.com") {
    const v = parsed.searchParams.get("v");
    if (parsed.pathname === "/watch" && v && id.test(v)) return `https://www.youtube-nocookie.com/embed/${v}`;
    const m = parsed.pathname.match(/^\/(embed|shorts)\/([\w-]{6,20})$/);
    if (m) return `https://www.youtube-nocookie.com/embed/${m[2]}`;
  }
  if (host === "youtu.be") {
    const v = parsed.pathname.slice(1);
    if (id.test(v)) return `https://www.youtube-nocookie.com/embed/${v}`;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = parsed.pathname.match(/^\/(?:video\/)?(\d{4,12})$/);
    if (m) return `https://player.vimeo.com/video/${m[1]}`;
  }
  return null;
}

// Who a form is from, as its respondents see it (T2.10.16): the
// organisation's name, logo and colours. A form's own theme colours win.
export interface RespondentBrand {
  name: string;
  logo?: string | null;
  primary_color?: string | null;
  background_color?: string | null;
}
