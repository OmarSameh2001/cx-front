import type { QuestionScoring, SectionTarget } from "./form";
import type { QuestionConfig } from "./question-config";
import type { Rule } from "@/utils/rules/engine";
import { fittingTags } from "@/utils/form/tags";

export type FieldType =
  | "single_choice"
  | "multi_choice"
  | "boolean"
  | "text"
  | "date"
  | "phone_number"
  | "email"
  | "file"
  | "scale"
  // E2.1
  | "long_text"
  | "dropdown"
  | "number"
  | "nps"
  | "rating"
  | "likert"
  | "choice_grid"
  | "checkbox_grid"
  | "currency"
  | "slider"
  | "image_choice"
  | "time"
  // E2.10
  | "ranking"
  | "lookup"
  // display blocks: shown to respondents, never answered
  | "heading"
  | "paragraph"
  | "image"
  | "video";

// content between questions: no answer, no score, never required
export const DISPLAY_TYPES: ReadonlySet<string> = new Set(["heading", "paragraph", "image", "video"]);
// rows x columns, answered with {row: column} ({row: [columns]} for checkboxes)
export const GRID_TYPES: ReadonlySet<string> = new Set(["likert", "choice_grid", "checkbox_grid"]);
// a display block may have no title; a question always has one
export const UNTITLED_TYPES: ReadonlySet<string> = new Set(["image", "video"]);

export function isDisplayType(type: string): boolean {
  return DISPLAY_TYPES.has(type);
}

export function isGridType(type: string): boolean {
  return GRID_TYPES.has(type);
}

export interface FormField {
  id: string;
  // id of the saved field on the backend; absent until the field is saved
  serverId?: number;
  question: string;
  type: FieldType;
  options?: string[];
  right_answer?: string;
  order: number;
  help_text?: string;
  is_required: boolean;
  score_weight: number;
  section_id?: number | null;
  branching?: Record<string, SectionTarget>;
  // what rules call the question (stable across saves); new ones get one here
  key: string;
  // the rule that shows the question; undefined: always (E2.3)
  visible_if?: Rule | null;
  // per-type settings; see dto/form/question-config.ts
  config?: QuestionConfig | null;
  // points per answer for scale, rating, NPS and Likert (E2.4)
  scoring?: QuestionScoring | null;
  // labels for reading results; "nps", "csat" and "ces" feed that metric (T2.7.3)
  tags?: string[] | null;
}

// The type menu's groups, in order. Labels are builder.fieldType.<type>.
export const FIELD_TYPE_GROUPS: { key: "choice" | "rating" | "text" | "number" | "grid" | "other" | "display"; types: FieldType[] }[] = [
  { key: "choice", types: ["single_choice", "multi_choice", "dropdown", "boolean", "image_choice", "ranking", "lookup"] },
  { key: "rating", types: ["scale", "rating", "nps", "slider"] },
  { key: "grid", types: ["likert", "choice_grid", "checkbox_grid"] },
  { key: "text", types: ["text", "long_text", "email", "phone_number"] },
  { key: "number", types: ["number", "currency", "date", "time"] },
  { key: "other", types: ["file"] },
  { key: "display", types: ["heading", "paragraph", "image", "video"] },
];

export const FIELD_TYPES: FieldType[] = FIELD_TYPE_GROUPS.flatMap((g) => g.types);

/** A key for a new question, in the server's format (32 hex characters). */
export function newFieldKey(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

export function createField(order: number, type: FieldType = "single_choice", defaults?: TypeDefaults): FormField {
  const base: FormField = {
    id: crypto.randomUUID(),
    key: newFieldKey(),
    question: "",
    type,
    order,
    is_required: false,
    score_weight: 0,
  };
  return withDefaultsForType(base, type, defaults);
}

// The backend rejects choice questions with fewer than two options.
export const MIN_CHOICE_OPTIONS = 2;

// answered from `options`: picking one or more, or putting them in order
export function isChoiceType(type: FieldType): boolean {
  return (
    type === "single_choice" || type === "multi_choice" || type === "dropdown" || type === "image_choice" || type === "ranking"
  );
}

/** A ranking's answer key, the options in their right order (JSON in right_answer). */
export function parseRankingKey(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const key = JSON.parse(value);
    return Array.isArray(key) && key.every((k) => typeof k === "string") ? key : [];
  } catch {
    return [];
  }
}

/** How many options a ranking puts in order: its top N, or all of them. */
export function rankedCount(options: string[] | null | undefined, config: QuestionConfig | null | undefined): number {
  const all = options?.length ?? 0;
  return config?.top_n ? Math.min(config.top_n, all) : all;
}

export function hasTooFewOptions(field: Pick<FormField, "type" | "options">): boolean {
  return isChoiceType(field.type) && (field.options?.length ?? 0) < MIN_CHOICE_OPTIONS;
}

function withMinOptions(options: string[] | undefined, name: (n: number) => string): string[] {
  const next = [...(options ?? [])];
  while (next.length < MIN_CHOICE_OPTIONS) next.push(name(next.length + 1));
  return next;
}

/**
 * The choices a comma-separated text names (how several correct answers are
 * stored), as the API reads it (split_choices in cx-api modules/forms/dto.py).
 * Options may hold commas themselves ("Yes, always"), so the longest run that
 * is an option is taken first; a part that is none is returned as it is.
 */
export function splitChoices(value: string, options: string[] | null | undefined): string[] {
  const known = new Set((options ?? []).map((o) => o.trim()));
  const parts = value.split(",");
  const out: string[] = [];
  let i = 0;
  while (i < parts.length) {
    let next = 0;
    for (let j = parts.length; j > i; j--) {
      const run = parts.slice(i, j).join(",").trim();
      if (run && known.has(run)) {
        out.push(run);
        next = j;
        break;
      }
    }
    if (!next) {
      const part = parts[i].trim();
      if (part) out.push(part);
      next = i + 1;
    }
    i = next;
  }
  return out;
}

// grids whose rows can each have a correct column (T2.10.5)
export const KEYED_GRID_TYPES: ReadonlySet<string> = new Set(["choice_grid", "checkbox_grid"]);

export type GridKey = Record<string, string | string[]>;

/** A grid's answer key, stored as JSON in right_answer; {} when there's none. */
export function parseGridKey(value: string | null | undefined): GridKey {
  if (!value) return {};
  try {
    const key = JSON.parse(value);
    return key && typeof key === "object" && !Array.isArray(key) ? (key as GridKey) : {};
  } catch {
    return {};
  }
}

/** The key as the backend stores it: the grid's rows in order, its own columns only. */
export function gridKeyText(
  key: GridKey,
  rows: string[] | undefined,
  columns: string[] | undefined,
  multiple: boolean
): string | undefined {
  const cols = new Set(columns ?? []);
  const out: GridKey = {};
  for (const row of rows ?? []) {
    const answer = key[row];
    if (multiple) {
      const picked = (Array.isArray(answer) ? answer : typeof answer === "string" ? [answer] : []).filter((c) => cols.has(c));
      if (picked.length) out[row] = Array.from(new Set(picked));
    } else if (typeof answer === "string" && cols.has(answer)) {
      out[row] = answer;
    }
  }
  return Object.keys(out).length ? JSON.stringify(out) : undefined;
}

/**
 * The correct answer if the backend would still accept it for this type and
 * these options, otherwise undefined. Choice answers are stored as option text
 * (a comma-joined list for multiple choice), so option edits can invalidate
 * them; a text question's is a free-text reference answer; a grid's is JSON
 * of row: column(s), checked against `config`'s rows and columns.
 */
export function validRightAnswer(
  type: FieldType,
  options: string[] | undefined,
  value: string | null | undefined,
  config?: QuestionConfig | null
): string | undefined {
  if (!value) return undefined;
  const opts = options ?? [];
  if (KEYED_GRID_TYPES.has(type)) {
    return gridKeyText(parseGridKey(value), config?.rows, config?.columns, type === "checkbox_grid");
  }
  if (type === "ranking") {
    const key = parseRankingKey(value);
    const fits = key.length === rankedCount(opts, config) && new Set(key).size === key.length && key.every((k) => opts.includes(k));
    return fits && key.length ? JSON.stringify(key) : undefined;
  }
  switch (type) {
    case "single_choice":
    case "dropdown":
      return opts.includes(value) ? value : undefined;
    case "multi_choice": {
      const trimmed = opts.map((o) => o.trim());
      const kept = Array.from(new Set(splitChoices(value, opts).filter((p) => trimmed.includes(p))));
      return kept.length > 0 ? kept.join(",") : undefined;
    }
    case "boolean":
      return ["true", "false"].includes(value.trim().toLowerCase()) ? value : undefined;
    case "text":
      return value.trim() ? value : undefined;
    default:
      return undefined;
  }
}

/** Correct answer after option text `from` became `to`; empty `to` drops it. */
export function renameInRightAnswer(
  field: Pick<FormField, "type" | "right_answer" | "config">,
  from: string,
  to: string,
  nextOptions: string[]
): string | undefined {
  const value = field.right_answer;
  if (field.type === "ranking" && value && !nextOptions.includes(from)) {
    const renamed = parseRankingKey(value).map((k) => (k === from ? to : k));
    return validRightAnswer(field.type, nextOptions, JSON.stringify(renamed), field.config);
  }
  // another option still carries the old text, so the answer still points at it
  if (!value || nextOptions.includes(from)) return validRightAnswer(field.type, nextOptions, value);
  const renamed =
    field.type === "multi_choice"
      ? splitChoices(value, [...nextOptions, from])
          .map((p) => (p === from.trim() ? to.trim() : p))
          .filter(Boolean)
          .join(",")
      : value === from
        ? to
        : value;
  return validRightAnswer(field.type, nextOptions, renamed);
}

// Text a new question of a type starts with, in the builder's language.
export interface TypeDefaults {
  option: (n: number) => string;
  likertColumns: string[];
  row: (n: number) => string;
  column: (n: number) => string;
}

const ENGLISH_DEFAULTS: TypeDefaults = {
  option: (n) => `Option ${n}`,
  likertColumns: ["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"],
  row: (n) => `Row ${n}`,
  column: (n) => `Column ${n}`,
};

// The config a question starts with when it becomes `type`. Settings that
// still mean the same thing (a picture on the question) carry over.
function configForType(field: FormField, type: FieldType, defaults: TypeDefaults): FormField["config"] {
  if (type === field.type && field.config !== undefined) return field.config;
  const image = type === "file" ? null : field.config?.image ?? field.config?.image_ref ?? null;
  const base = image ? { image } : {};
  switch (type) {
    case "likert":
      return { ...base, rows: field.config?.rows ?? [defaults.row(1)], columns: defaults.likertColumns };
    case "choice_grid":
    case "checkbox_grid":
      return {
        ...base,
        rows: field.config?.rows ?? [defaults.row(1)],
        columns: field.config?.columns ?? [defaults.column(1), defaults.column(2)],
      };
    case "image":
      return null; // needs its own picture
    case "video":
      return { url: "" };
    case "heading":
    case "paragraph":
      return null;
    case "file":
      return image ? { image_ref: image } : null;
    default:
      return Object.keys(base).length ? base : null;
  }
}

export function withDefaultsForType(field: FormField, type: FieldType, defaults: TypeDefaults = ENGLISH_DEFAULTS): FormField {
  let options: string[] | undefined;
  switch (type) {
    case "single_choice":
    case "multi_choice":
    case "dropdown":
    case "image_choice":
    case "ranking":
      options = withMinOptions(field.options, defaults.option);
      break;
    case "scale":
      options = field.options && field.options.length === 2 ? field.options : ["", ""];
      break;
    case "boolean":
      options = ["Yes", "No"];
      break;
    default:
      options = undefined;
  }
  const config = configForType(field, type, defaults);
  const display = isDisplayType(type);
  // keep the correct answer only where it still fits the new type and options
  return {
    ...field,
    type,
    options,
    config,
    right_answer: validRightAnswer(type, options, field.right_answer, config),
    // points (and a short answer's accepted answers) are per answer of one type
    scoring: type === field.type ? field.scoring : null,
    tags: display ? null : tagsForType(field, type, config),
    ...(display ? { is_required: false, score_weight: 0, branching: undefined } : {}),
  };
}

// Tags that still fit; an NPS question measures NPS unless its tag is removed.
function tagsForType(field: FormField, type: FieldType, config: QuestionConfig | null | undefined): string[] | null {
  const tags = fittingTags({ type, config, tags: field.tags }) ?? [];
  if (type === "nps" && field.type !== "nps" && !tags.includes("nps")) tags.unshift("nps");
  return tags.length > 0 ? tags : null;
}

export type IncompleteReason =
  | "needsPicture"
  | "needsVideoLink"
  | "gridNeedsRows"
  | "gridNeedsColumns"
  | "gridRowsDistinct"
  | "gridColumnsDistinct";

/** Why the builder can't save this question as it is (builder.incomplete.<reason>), or null. */
export function incompleteReason(field: FormField): IncompleteReason | null {
  if (field.type === "image" && !field.config?.image) return "needsPicture";
  if (field.type === "video" && !field.config?.url) return "needsVideoLink";
  if (isGridType(field.type)) {
    const rows = field.config?.rows ?? [];
    const columns = field.config?.columns ?? [];
    if (rows.length < 1 || rows.some((r) => !r.trim())) return "gridNeedsRows";
    if (columns.length < 2 || columns.some((c) => !c.trim())) return "gridNeedsColumns";
    if (new Set(rows.map((r) => r.trim())).size !== rows.length) return "gridRowsDistinct";
    if (new Set(columns.map((c) => c.trim())).size !== columns.length) return "gridColumnsDistinct";
  }
  return null;
}
