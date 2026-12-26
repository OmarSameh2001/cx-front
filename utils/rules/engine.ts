// The shared rule engine (E1.7), for the browser: the same JSON rule format
// and results as the API's evaluator (cx-api/common/services/rules/engine.py).
//
// A rule is JSON: a literal (null, true/false, a number, a string), a list of
// rules (each one evaluated), or an operation, an object with exactly one key,
// the operator, whose value holds its arguments: {"<": [{"var": "nps"}, 7]}.
// A value that isn't a list is one argument: {"var": "nps"} is {"var": ["nps"]}.
//
// The format's JSON Schema, which lists and describes every operator, is
// cx-api/common/services/rules/rule.schema.json. Both evaluators run the
// examples in cx-api/common/services/rules/cases.json (here:
// e2e/rule-engine.spec.ts), so a rule shown or hidden in the browser is
// checked the same way on the server.
//
// Two kinds of failure:
// - A malformed rule (unknown operator, wrong number of arguments, too deep
//   or too big) throws RuleError, from validateRule() and evaluateRule().
// - A well-formed rule given unexpected data never throws: arithmetic on
//   something that isn't a number gives null, a comparison between different
//   types is false, a missing variable is null (or the default given).
//
// Nothing here runs code: strings are data, and properties are read only
// when they are the data's own (never a prototype's).

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type Rule = JsonValue;

export const MAX_DEPTH = 32;
export const MAX_NODES = 1000;

/** operator -> [min args, max args or null for no limit] */
export const ARITY: Readonly<Record<string, readonly [number, number | null]>> = Object.freeze({
  var: [1, 2],
  and: [1, null],
  or: [1, null],
  not: [1, 1],
  if: [2, null],
  "==": [2, 2],
  "!=": [2, 2],
  "<": [2, 3],
  "<=": [2, 3],
  ">": [2, 2],
  ">=": [2, 2],
  "+": [1, null],
  "-": [1, 2],
  "*": [1, null],
  "/": [2, 2],
  "%": [2, 2],
  abs: [1, 1],
  round: [1, 2],
  min: [1, null],
  max: [1, null],
  sum: [1, null],
  avg: [1, null],
  in: [2, 2],
  any_of: [2, 2],
  all_of: [2, 2],
  length: [1, 1],
  empty: [1, 1],
  lower: [1, 1],
  days_between: [2, 2],
  working_days_between: [2, 2],
});

export const OPERATORS: readonly string[] = Object.freeze(Object.keys(ARITY));

/** The rule itself is malformed. `path` points at the bad part. */
export class RuleError extends Error {
  readonly path: string;
  readonly reason: string;

  constructor(reason: string, path = "$") {
    super(`${path}: ${reason}`);
    this.name = "RuleError";
    this.path = path;
    this.reason = reason;
  }
}

const ISO_DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/;
const INDEX = /^(0|[1-9][0-9]*)$/;
const DAY_MS = 86_400_000;

type Obj = { [key: string]: unknown };

// ── values ──────────────────────────────────────────────────────────────────

function isNumber(v: unknown): v is number {
  return typeof v === "number";
}

function isObject(v: unknown): v is Obj {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** A computed number as JSON can carry it: Infinity and NaN become null. */
function num(x: number): number | null {
  if (!Number.isFinite(x)) return null;
  return x === 0 ? 0 : x; // no -0
}

/** false, null, 0, "" and [] are false; everything else is true. */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false) return false;
  if (isNumber(v)) return v !== 0 && !Number.isNaN(v);
  if (typeof v === "string" || Array.isArray(v)) return v.length > 0;
  return true;
}

/** Strict, deep equality. Numbers compare by value; no other conversions:
 *  "1" is not 1, and true is not 1. */
export function equal(a: unknown, b: unknown): boolean {
  if (isNumber(a) && isNumber(b)) return a === b;
  if (typeof a === "boolean" || typeof b === "boolean") return a === b;
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a === null || a === undefined) && (b === null || b === undefined);
  }
  if (typeof a === "string" && typeof b === "string") return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
    );
  }
  return false;
}

// Strings order by code point, like Python; JS's < compares UTF-16 units,
// which puts characters beyond U+FFFF (emoji) before U+E000–U+FFFF.
function compareStrings(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

/** -1, 0 or 1 for two numbers or two strings; null when they can't be ordered. */
function compare(a: unknown, b: unknown): number | null {
  if (isNumber(a) && isNumber(b)) return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "string" && typeof b === "string") return compareStrings(a, b);
  return null;
}

/** Every value as a number, with lists spread out one level; null if
 *  anything isn't a number. */
function numbers(values: unknown[]): number[] | null {
  const out: number[] = [];
  for (const v of values) {
    for (const item of Array.isArray(v) ? v : [v]) {
      if (!isNumber(item)) return null;
      out.push(item);
    }
  }
  return out;
}

/** [found, value] for a dotted path: "a.b.0" reads data.a.b[0]. */
function lookup(data: unknown, path: unknown): [boolean, unknown] {
  if (isNumber(path)) path = String(path);
  if (typeof path !== "string") return [false, null];
  if (path === "") return [true, data === undefined ? null : data];
  let current: unknown = data;
  for (const part of path.split(".")) {
    if (Array.isArray(current)) {
      if (!INDEX.test(part) || Number(part) >= current.length) return [false, null];
      current = current[Number(part)];
    } else if (isObject(current)) {
      if (!Object.hasOwn(current, part)) return [false, null];
      current = current[part];
    } else {
      return [false, null];
    }
  }
  return [true, current === undefined ? null : current];
}

/** Days since 0001-01-01 for an ISO date (or a timestamp starting with one). */
function parseDate(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = ISO_DATE.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1) return null;
  const date = new Date(0);
  // setUTCFullYear, not Date.UTC: Date.UTC maps years 0–99 to 1900–1999
  date.setUTCFullYear(y, mo - 1, d);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    return null; // 2026-02-30 and the like
  }
  return Math.round(date.getTime() / DAY_MS);
}

/** ISO weekday (1 Monday to 7 Sunday) of a parsed date: day 0 was a Thursday. */
const weekdayOf = (day: number) => ((((day + 3) % 7) + 7) % 7) + 1;

/** The weekend and holidays of data.calendar; null unless it is whole: a list
 *  of ISO weekdays and a list of dates. */
function calendarOf(data: unknown): { weekend: Set<unknown>; holidays: number[] } | null {
  if (!isObject(data) || !Object.hasOwn(data, "calendar")) return null;
  const found = data.calendar;
  if (!isObject(found) || !Object.hasOwn(found, "weekend") || !Object.hasOwn(found, "holidays")) return null;
  const { weekend, holidays } = found;
  if (!Array.isArray(weekend) || !Array.isArray(holidays)) return null;
  if (!weekend.every((d) => isNumber(d) && Number.isInteger(d) && d >= 1 && d <= 7)) return null;
  const days = holidays.map(parseDate);
  if (days.some((d) => d === null)) return null;
  return { weekend: new Set(weekend), holidays: days as number[] };
}

/** Working days from start to end, both included; 0 when end is earlier.
 *  Counted by whole weeks, so the span's length doesn't matter. */
function workingDays(start: number, end: number, weekend: Set<unknown>, holidays: number[]): number {
  if (end < start) return 0;
  const works = (day: number) => !weekend.has(weekdayOf(day));
  const total = end - start + 1;
  const rest = total % 7;
  let perWeek = 0;
  let count = 0;
  for (let i = 0; i < 7; i++) {
    if (!works(start + i)) continue;
    perWeek += 1;
    if (i < rest) count += 1;
  }
  const lost = new Set(holidays.filter((h) => h >= start && h <= end && works(h)));
  return count + ((total - rest) / 7) * perWeek - lost.size;
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
const contains = (items: unknown[], value: unknown) => items.some((item) => equal(item, value));

// ── validation ──────────────────────────────────────────────────────────────

function argsOf(node: Obj): [string, unknown[]] {
  const op = Object.keys(node)[0];
  const raw = node[op];
  return [op, Array.isArray(raw) ? raw : [raw]];
}

/** Throws RuleError if the rule is malformed. */
export function validateRule(rule: unknown): void {
  let nodes = 0;

  const walk = (node: unknown, path: string, depth: number): void => {
    nodes += 1;
    if (nodes > MAX_NODES) throw new RuleError(`rule has more than ${MAX_NODES} parts`, path);
    if (depth > MAX_DEPTH) throw new RuleError(`rule is nested more than ${MAX_DEPTH} levels deep`, path);
    if (node === null || typeof node === "boolean" || typeof node === "string") return;
    if (isNumber(node)) {
      if (!Number.isFinite(node)) throw new RuleError("numbers must be finite", path);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
      return;
    }
    if (!isObject(node)) throw new RuleError(`unsupported value of type ${typeof node}`, path);
    if (Object.keys(node).length !== 1) {
      throw new RuleError("an operation must have exactly one operator", path);
    }
    const [op, args] = argsOf(node);
    if (!Object.hasOwn(ARITY, op)) throw new RuleError(`unknown operator '${op}'`, path);
    const [low, high] = ARITY[op];
    if (args.length < low || (high !== null && args.length > high)) {
      const wanted = low === high ? `${low}` : high !== null ? `${low} to ${high}` : `at least ${low}`;
      throw new RuleError(`'${op}' takes ${wanted} argument(s), got ${args.length}`, path);
    }
    args.forEach((arg, i) => walk(arg, `${path}.${op}[${i}]`, depth + 1));
  };

  walk(rule, "$", 0);
}

// ── evaluation ──────────────────────────────────────────────────────────────

type Ev = (node: unknown) => unknown;
type Op = (args: unknown[], data: unknown, ev: Ev) => unknown;

function arith(args: unknown[], ev: Ev): number[] | null {
  const values = args.map(ev);
  return values.every(isNumber) ? (values as number[]) : null;
}

const ordered =
  (ok: (c: number) => boolean): Op =>
  (args, _data, ev) => {
    const values = args.map(ev);
    for (let i = 0; i + 1 < values.length; i++) {
      const c = compare(values[i], values[i + 1]);
      if (c === null || !ok(c)) return false;
    }
    return true;
  };

const reduce =
  (kind: "min" | "max" | "sum" | "avg"): Op =>
  (args, _data, ev) => {
    const nums = numbers(args.map(ev));
    if (nums === null) return null;
    if (nums.length === 0) return kind === "sum" ? 0 : null;
    let acc = kind === "min" || kind === "max" ? nums[0] : 0;
    for (let i = 0; i < nums.length; i++) {
      const n = nums[i];
      if (kind === "min") acc = n < acc ? n : acc;
      else if (kind === "max") acc = n > acc ? n : acc;
      else acc += n;
    }
    return num(kind === "avg" ? acc / nums.length : acc);
  };

const OPS: Record<string, Op> = {
  var: (args, data, ev) => {
    const [found, value] = lookup(data, ev(args[0]));
    if ((!found || value === null) && args.length > 1) return ev(args[1]);
    return found ? value : null;
  },
  and: (args, _data, ev) => args.every((a) => truthy(ev(a))),
  or: (args, _data, ev) => args.some((a) => truthy(ev(a))),
  not: (args, _data, ev) => !truthy(ev(args[0])),
  if: (args, _data, ev) => {
    let i = 0;
    for (; i + 1 < args.length; i += 2) {
      if (truthy(ev(args[i]))) return ev(args[i + 1]);
    }
    return i < args.length ? ev(args[i]) : null;
  },
  "==": (args, _data, ev) => equal(ev(args[0]), ev(args[1])),
  "!=": (args, _data, ev) => !equal(ev(args[0]), ev(args[1])),
  "<": ordered((c) => c < 0),
  "<=": ordered((c) => c <= 0),
  ">": ordered((c) => c > 0),
  ">=": ordered((c) => c >= 0),
  "+": (args, _data, ev) => {
    const nums = arith(args, ev);
    return nums === null ? null : num(nums.reduce((t, n) => t + n, 0));
  },
  "-": (args, _data, ev) => {
    const nums = arith(args, ev);
    if (nums === null) return null;
    return num(nums.length === 1 ? -nums[0] : nums[0] - nums[1]);
  },
  "*": (args, _data, ev) => {
    const nums = arith(args, ev);
    return nums === null ? null : num(nums.reduce((p, n) => p * n, 1));
  },
  "/": (args, _data, ev) => {
    const nums = arith(args, ev);
    return nums === null || nums[1] === 0 ? null : num(nums[0] / nums[1]);
  },
  "%": (args, _data, ev) => {
    // JS % keeps the dividend's sign, as Python's math.fmod does
    const nums = arith(args, ev);
    return nums === null || nums[1] === 0 ? null : num(nums[0] % nums[1]);
  },
  abs: (args, _data, ev) => {
    const v = ev(args[0]);
    return isNumber(v) ? num(Math.abs(v)) : null;
  },
  round: (args, _data, ev) => {
    const v = ev(args[0]);
    const digits = args.length > 1 ? ev(args[1]) : 0;
    if (!isNumber(v) || !isNumber(digits)) return null;
    if (!Number.isInteger(digits) || digits < 0 || digits > 10) return null;
    const factor = 10 ** digits;
    // half away from zero, the same in Python and JS (Math.round rounds -2.5 to -2)
    const magnitude = Math.floor(Math.abs(v) * factor + 0.5) / factor;
    return num(v < 0 ? -magnitude : magnitude);
  },
  min: reduce("min"),
  max: reduce("max"),
  sum: reduce("sum"),
  avg: reduce("avg"),
  in: (args, _data, ev) => {
    const needle = ev(args[0]);
    const haystack = ev(args[1]);
    if (typeof haystack === "string") return typeof needle === "string" && haystack.includes(needle);
    if (Array.isArray(haystack)) return contains(haystack, needle);
    return false;
  },
  any_of: (args, _data, ev) => {
    const value = ev(args[0]);
    const options = ev(args[1]);
    if (!Array.isArray(options) || value === null || value === undefined) return false;
    return asList(value).some((v) => contains(options, v));
  },
  all_of: (args, _data, ev) => {
    const value = ev(args[0]);
    const required = ev(args[1]);
    if (!Array.isArray(required)) return false;
    const chosen = value === null || value === undefined ? [] : asList(value);
    return required.every((r) => contains(chosen, r));
  },
  length: (args, _data, ev) => {
    const v = ev(args[0]);
    // characters (code points), as Python counts them: "😀" is 1, not 2
    if (typeof v === "string") return [...v].length;
    return Array.isArray(v) ? v.length : null;
  },
  empty: (args, _data, ev) => {
    const v = ev(args[0]);
    if (v === null || v === undefined || v === "") return true;
    if (Array.isArray(v)) return v.length === 0;
    return isObject(v) && Object.keys(v).length === 0;
  },
  // toLowerCase matches Python's lower() for Arabic and English; a few
  // scripts differ at the edges (Greek final sigma), so don't rely on those
  lower: (args, _data, ev) => {
    const v = ev(args[0]);
    return typeof v === "string" ? v.toLowerCase() : null;
  },
  days_between: (args, _data, ev) => {
    const start = parseDate(ev(args[0]));
    const end = parseDate(ev(args[1]));
    return start === null || end === null ? null : num(end - start);
  },
  working_days_between: (args, data, ev) => {
    const start = parseDate(ev(args[0]));
    const end = parseDate(ev(args[1]));
    const calendar = calendarOf(data);
    if (start === null || end === null || calendar === null) return null;
    return num(workingDays(start, end, calendar.weekend, calendar.holidays));
  },
};

/** The rule's value for this data. Throws RuleError only if the rule is
 *  malformed (see validateRule). */
export function evaluateRule(rule: unknown, data: unknown = null): unknown {
  validateRule(rule);
  const ev: Ev = (node) => {
    if (Array.isArray(node)) return node.map(ev);
    if (!isObject(node)) return node === undefined ? null : node;
    const [op, args] = argsOf(node);
    return OPS[op](args, data, ev);
  };
  return ev(rule);
}
