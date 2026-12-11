import { isDisplayType, isGridType } from "@/dto/form/form-field";
import { MAX_OTHER_LENGTH, type AnswerValidation, type QuestionConfig } from "@/dto/form/question-config";
import { isAnswerMissing, isIncomplete } from "./branching";
import { plainDigits } from "./digits";
import { currencyDecimals } from "./currency";

// What can be wrong with a typed answer, checked in the browser so a
// respondent hears about it on the question, in the page's language. The API
// makes the same checks (cx-api modules/submissions/answer_rules.py), and is
// the one that decides.

export interface CheckedField {
  id: number;
  type: string;
  is_required: boolean;
  config?: QuestionConfig | null;
  // the choices, to tell an "Other" text from an option (T2.10.2)
  options?: string[] | null;
}

export type AnswerProblem = {
  // the message: validation.answer.<key>
  key:
    | "required"
    | "everyRow"
    | "number"
    | "whole"
    | "min"
    | "max"
    | "decimals"
    | "step"
    | "email"
    | "phone"
    | "date"
    | "time"
    | "tooLong"
    // E2.10
    | "custom"
    | "gt"
    | "lt"
    | "eq"
    | "ne"
    | "between"
    | "notBetween"
    | "contains"
    | "notContains"
    | "url"
    | "minLength"
    | "pattern"
    | "otherTooLong"
    | "selectMin"
    | "selectMax"
    | "selectExact"
    | "exclusive"
    | "onePerColumn"
    | "filesCount"
    | "dateTime"
    | "dayMonth"
    | "dayMonthTime"
    | "duration"
    | "rankAll"
    | "rankTop";
  values?: Record<string, string | number>;
};

const MAX_TEXT_LENGTH = 5000;
const MAX_LONG_TEXT_LENGTH = 20000;
const MAX_SHORT_LENGTH = 255;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const PHONE = /^\+?[0-9 ()\-.]{3,32}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T([01][0-9]|2[0-3]):[0-5][0-9]$/;
const DAY_MONTH = /^--(\d{2})-(\d{2})$/;
const DAY_MONTH_TIME = /^--(\d{2})-(\d{2})T([01][0-9]|2[0-3]):[0-5][0-9]$/;
const DURATION = /^[0-9]{1,3}:[0-5][0-9]:[0-5][0-9]$/;
// a web address, as the API checks it (answer_rules.py _URL)
const URL_PATTERN = /^(https?:\/\/)?([\p{L}\p{N}_-]+\.)+[\p{L}\p{N}_-]{2,}(:[0-9]{1,5})?([/?#]\S*)?$/iu;

function plainDigitsOf(value: unknown): unknown {
  return typeof value === "string" ? plainDigits(value) : value;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

const g = (n: number | null | undefined) => (n == null ? "" : String(n));

function failed(rule: AnswerValidation, problem: AnswerProblem): AnswerProblem {
  return rule.message ? { key: "custom", values: { message: rule.message } } : problem;
}

// A repeated group that itself repeats or has alternatives, like (a+)+ or
// (a|ab)*: the API runs patterns on RE2, which takes the same time whatever
// is typed, but the browser's engine can take minutes on them and freeze the
// page. The browser leaves those, and very long answers, to the API.
const NESTED_REPEAT = /\((?:[^()\\]|\\.)*(?:[*+}|]|\{\d)(?:[^()\\]|\\.)*\)\s*(?:[*+]|\{\d)/;
const LONGEST_CHECKED = 1000;

// A pattern the browser can run; null when it can't or shouldn't (RE2 and
// JavaScript differ a little): the API still checks it. `whole` anchors it
// to the whole answer, as RE2's full match does: "a|ab" takes all of "ab".
function browserPattern(pattern: string, whole: boolean): RegExp | null {
  if (NESTED_REPEAT.test(pattern)) return null;
  const source = whole ? `^(?:${pattern})$` : pattern;
  for (const flags of ["u", ""]) {
    try {
      return new RegExp(source, flags);
    } catch {
      // try the next
    }
  }
  return null;
}

/** Why a typed answer fails its question's response validation (T2.10.1). */
function validationProblem(rule: AnswerValidation, value: string): AnswerProblem | null {
  switch (rule.kind) {
    case "number": {
      const text = plainDigits(value).replace("\u066b", ".").trim();
      const n = text === "" ? NaN : Number(text);
      if (!Number.isFinite(n)) return failed(rule, { key: "number" });
      const a = rule.value ?? null;
      const b = rule.value2 ?? null;
      if (rule.op === "between" || rule.op === "not_between") {
        const inside = a != null && b != null && a <= n && n <= b;
        const ok = rule.op === "between" ? inside : !inside;
        return ok ? null : failed(rule, { key: rule.op === "between" ? "between" : "notBetween", values: { min: g(a), max: g(b) } });
      }
      const checks: Record<string, [boolean, AnswerProblem]> = {
        is_number: [true, { key: "number" }],
        whole: [Number.isInteger(n), { key: "whole" }],
        gt: [a != null && n > a, { key: "gt", values: { value: g(a) } }],
        gte: [a != null && n >= a, { key: "min", values: { min: g(a) } }],
        lt: [a != null && n < a, { key: "lt", values: { value: g(a) } }],
        lte: [a != null && n <= a, { key: "max", values: { max: g(a) } }],
        eq: [a != null && n === a, { key: "eq", values: { value: g(a) } }],
        ne: [a != null && n !== a, { key: "ne", values: { value: g(a) } }],
      };
      const [ok, problem] = checks[rule.op] ?? [true, { key: "number" }];
      return ok ? null : failed(rule, problem);
    }
    case "text": {
      if (rule.op === "contains" || rule.op === "not_contains") {
        const found = value.toLocaleLowerCase().includes((rule.value ?? "").toLocaleLowerCase());
        if (found === (rule.op === "contains")) return null;
        return failed(rule, { key: rule.op === "contains" ? "contains" : "notContains", values: { text: rule.value ?? "" } });
      }
      if (rule.op === "email") return EMAIL.test(value.trim()) ? null : failed(rule, { key: "email" });
      return URL_PATTERN.test(value.trim()) ? null : failed(rule, { key: "url" });
    }
    case "length": {
      const length = [...value].length;
      if (rule.op === "min" && length < rule.value) return failed(rule, { key: "minLength", values: { min: rule.value } });
      if (rule.op === "max" && length > rule.value) return failed(rule, { key: "tooLong", values: { max: rule.value } });
      return null;
    }
    case "regex": {
      const whole = rule.op === "matches" || rule.op === "not_matches";
      const pattern = value.length <= LONGEST_CHECKED ? browserPattern(rule.value, whole) : null;
      if (!pattern) return null;
      const hit = pattern.test(value);
      const ok = rule.op === "matches" || rule.op === "contains" ? hit : !hit;
      return ok ? null : failed(rule, { key: "pattern" });
    }
  }
}

function dateProblem(config: QuestionConfig, value: unknown): AnswerProblem | null {
  if (typeof value !== "string") return { key: "date" };
  const withYear = config.include_year ?? true;
  const withTime = !!config.include_time;
  if (withYear) {
    const ok = withTime ? DATE_TIME.test(value) : DATE.test(value);
    const day = value.slice(0, 10);
    const real = ok && !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;
    return real ? null : { key: withTime ? "dateTime" : "date" };
  }
  const m = value.match(withTime ? DAY_MONTH_TIME : DAY_MONTH);
  const key = withTime ? "dayMonthTime" : "dayMonth";
  if (!m) return { key };
  // 2000 is a leap year, so 29 February is a day of the year too
  const month = Number(m[1]);
  const day = Number(m[2]);
  const date = new Date(Date.UTC(2000, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? null : { key };
}

// Why a choice answer can't be sent: an "Other" text too long, or too few or
// too many picks (T2.10.2, T2.10.3).
function choiceProblem(field: CheckedField, value: unknown): AnswerProblem | null {
  const config = field.config ?? {};
  const known = new Set(field.options ?? []);
  const picked = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : typeof value === "string" ? [value] : [];
  const other = config.allow_other ? picked.find((p) => !known.has(p)) : undefined;
  if (other !== undefined && [...other].length > MAX_OTHER_LENGTH) return { key: "otherTooLong", values: { max: MAX_OTHER_LENGTH } };
  const exclusive = field.type === "multi_choice" ? config.exclusive_option : null;
  if (exclusive && picked.includes(exclusive) && picked.length > 1) return { key: "exclusive", values: { option: exclusive } };
  const several = field.type === "multi_choice" || (field.type === "image_choice" && !!config.multiple);
  if (!several) return null;
  const low = config.min_selected ?? null;
  const high = config.max_selected ?? null;
  if (low && high && low === high && picked.length !== low) return { key: "selectExact", values: { count: low } };
  if (low && picked.length < low) return { key: "selectMin", values: { min: low } };
  if (high && picked.length > high) return { key: "selectMax", values: { max: high } };
  return null;
}

// Why an answer that was given can't be one, or null. Choices and points
// come from a fixed set, so mostly what is typed is checked.
function typedProblem(field: CheckedField, value: unknown): AnswerProblem | null {
  const config = field.config ?? {};
  switch (field.type) {
    case "single_choice":
    case "multi_choice":
    case "image_choice":
      return choiceProblem(field, value);
    case "ranking": {
      // the first N, or every option, in order (T2.10.9)
      const ranked = Array.isArray(value) ? value.length : 0;
      const all = field.options?.length ?? 0;
      const topN = config.top_n ? Math.min(config.top_n, all) : null;
      if (topN && ranked < topN) return { key: "rankTop", values: { count: topN } };
      if (!topN && ranked < all) return { key: "rankAll" };
      return null;
    }
    case "choice_grid":
    case "checkbox_grid": {
      if (!config.one_per_column || typeof value !== "object" || value === null) return null;
      const used = Object.values(value as Record<string, unknown>).flatMap((a) =>
        Array.isArray(a) ? a : typeof a === "string" && a ? [a] : []
      );
      return new Set(used).size === used.length ? null : { key: "onePerColumn" };
    }
    case "file": {
      const most = config.max_files ?? 1;
      return Array.isArray(value) && value.length > most ? { key: "filesCount", values: { max: most } } : null;
    }
    case "number":
    case "currency":
    case "slider": {
      const n = asNumber(value);
      if (n === null) return { key: "number" };
      if (field.type === "currency") {
        const places = currencyDecimals(config.currency, config.decimals);
        if (Math.abs(n * 10 ** places - Math.round(n * 10 ** places)) > 1e-6) return { key: "decimals", values: { max: places } };
      }
      if (field.type === "number" && config.integer_only && !Number.isInteger(n)) return { key: "whole" };
      const min = config.min ?? (field.type === "currency" ? 0 : null);
      const max = config.max ?? null;
      if (min != null && n < min) return { key: "min", values: { min } };
      if (max != null && n > max) return { key: "max", values: { max } };
      if (field.type === "slider") {
        const step = config.step ?? 1;
        const steps = (n - (config.min ?? 0)) / step;
        if (Math.abs(steps - Math.round(steps)) > 1e-6) return { key: "step", values: { step } };
      }
      return null;
    }
    case "email":
      return typeof value === "string" && value.length <= MAX_SHORT_LENGTH && EMAIL.test(value.trim())
        ? null
        : { key: "email" };
    case "phone_number":
      return typeof value === "string" && PHONE.test(plainDigits(value)) ? null : { key: "phone" };
    case "date":
      return dateProblem(config, plainDigitsOf(value));
    case "time":
      if (config.mode === "duration") {
        return typeof value === "string" && DURATION.test(plainDigits(value)) ? null : { key: "duration" };
      }
      return typeof value === "string" && TIME.test(plainDigits(value)) ? null : { key: "time" };
    case "text":
    case "long_text": {
      const max = field.type === "text" ? MAX_TEXT_LENGTH : config.max_length ?? MAX_LONG_TEXT_LENGTH;
      // counted as the API counts: one per character, not per UTF-16 unit
      if (typeof value === "string" && [...value].length > max) return { key: "tooLong", values: { max } };
      return typeof value === "string" && config.validation ? validationProblem(config.validation, value) : null;
    }
    default:
      return null;
  }
}

/** Why this question can't be sent as it is, or null. */
export function answerProblem(field: CheckedField, value: unknown): AnswerProblem | null {
  if (isDisplayType(field.type)) return null;
  if (field.is_required && isIncomplete(field, value)) {
    return { key: isGridType(field.type) && !isAnswerMissing(value) ? "everyRow" : "required" };
  }
  return isAnswerMissing(value) ? null : typedProblem(field, value);
}

/** The first question, in the order shown, that can't be sent as it is. */
export function firstProblem<F extends CheckedField>(
  fields: F[],
  answers: Record<string, unknown>
): { field: F; problem: AnswerProblem } | null {
  for (const field of fields) {
    const problem = answerProblem(field, answers[String(field.id)]);
    if (problem) return { field, problem };
  }
  return null;
}

/** The answers without those that aren't valid yet: what a timed attempt sends when time runs out. */
export function validAnswers(fields: CheckedField[], answers: Record<string, unknown>): Record<string, unknown> {
  const out = { ...answers };
  for (const field of fields) {
    const key = String(field.id);
    if (key in out && answerProblem({ ...field, is_required: false }, out[key])) out[key] = null;
  }
  return out;
}

export function questionElementId(fieldId: number): string {
  return `question-${fieldId}`;
}

/** Brings a question into view and puts the keyboard on its first control. */
export function showQuestion(fieldId: number): void {
  // after the page that holds it has rendered
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const card = document.getElementById(questionElementId(fieldId));
      if (!card) return;
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card
        .querySelector<HTMLElement>("input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])")
        ?.focus({ preventScroll: true });
    })
  );
}
