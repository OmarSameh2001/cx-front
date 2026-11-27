// Per-type question settings, stored in a question's `config` (cx-api
// modules/forms/dto.py: QUESTION_CONFIG_SCHEMAS is the source of truth).
// The API serves every config with its defaults filled in; the builder only
// needs the defaults below for questions it creates.

export interface MediaRef {
  file_id: number;
  alt?: string | null;
}

export interface QuestionConfig {
  // a picture shown with the question (file questions call it image_ref)
  image?: MediaRef | null;
  image_ref?: MediaRef | null;
  // choices: one picture per option, by position
  option_images?: (MediaRef | null)[] | null;
  // image choice: pick several
  multiple?: boolean;
  // scale, number, currency, slider
  min?: number | null;
  max?: number | null;
  allow_na?: boolean;
  step?: number;
  integer_only?: boolean;
  unit?: string | null;
  currency?: Currency;
  // nps, slider
  low_label?: string | null;
  high_label?: string | null;
  // rating
  levels?: number;
  // long answer
  max_length?: number | null;
  // grids
  rows?: string[];
  columns?: string[];
  // video block
  url?: string;
  // file questions' upload limits (managed by their own editor)
  max_mb?: number | null;
  allowed_types?: string[] | null;
}

export const CURRENCIES = ["SAR", "EGP", "AED", "USD"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const SCALE_MAX = { min: 3, max: 10 };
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
