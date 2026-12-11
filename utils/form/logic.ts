// Form logic (E2.3), for the browser: which questions a respondent is
// shown and which sections their path goes through, from rules in the shared
// format (utils/rules/engine.ts). The API runs the same logic
// (cx-api/modules/forms/logic.py) to check what it is sent; both run the
// examples in cx-api/modules/forms/logic_cases.json (here:
// e2e/form-logic.spec.ts), so keep the two in step.
//
// Rules read their data through `var`:
//   {"var": "q.<key>"}        an earlier question's answer (by field key),
//                             cleaned up per type: see answerValue
//   {"var": "q.<key>.<row>"}  a grid row's answer, rows counted from 0
//   {"var": "hidden.<name>"}  a value from the signed prefilled link
//   {"var": "respondent.unit"} a signed-in respondent's unit id, and
//   {"var": "respondent.role"} their role id, which the server took from
//                             their token (T2.11.13); null on a public link
//
// A question is shown when it is on the path (its section was visited, or
// it has no section) and its `visible_if` holds (no rule: always). A hidden
// question's answer reads as null, for every rule. A section's routes are
// tried in order after it: the first whose `when` holds says where to go;
// none does: `next_section_id`, else the next section. Old forms keep
// `branching` on a question; sectionRoutes reads it as routes. A question is
// required when `is_required` says so or its `config.required_if` rule holds
// (T2.11.14); path.required lists those, and exams don't use the rule.

import { RuleError, evaluateRule, truthy, type Rule } from "@/utils/rules/engine";

export type SectionTarget = number | "end";

export interface LogicRoute {
  when: Rule;
  to: SectionTarget;
}

export interface LogicSection {
  id: number;
  order?: number | null;
  next_section_id?: SectionTarget | null;
  routes?: unknown;
}

export interface LogicField {
  id: number;
  key?: string | null;
  type: string;
  order?: number | null;
  section_id?: number | null;
  visible_if?: Rule | null;
  branching?: Record<string, SectionTarget> | null;
  options?: string[] | null;
  config?: { rows?: unknown; allow_other?: unknown; required_if?: Rule | null } | null;
}

export interface Path {
  /** Sections visited, in order; null when the form has no sections. */
  sections: number[] | null;
  /** Ids of the fields shown (questions and display blocks). */
  shown: Set<number>;
  /** Ids of the shown questions a `required_if` rule makes required. */
  required: Set<number>;
}

const KEY = "[A-Za-z0-9_-]{1,32}";
const ANSWER_REF = new RegExp(`^q\\.(${KEY})(?:\\.(0|[1-9][0-9]{0,2}))?$`);
const HIDDEN_REF = /^hidden\.([a-z][a-z0-9_]{0,39})$/;
const RESPONDENT_REF = /^respondent\.(unit|role)$/;
const RESPONDENT_KEYS = ["unit", "role"] as const;
// the number answers may be written as, the same in Python and JS
const NUMBER = /^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$/;
const BLANKS = /^[ \t\n\r]+|[ \t\n\r]+$/g;

const DISPLAY_TYPES = new Set(["heading", "paragraph", "image", "video"]);
const GRID_TYPES = new Set(["likert", "choice_grid", "checkbox_grid"]);
const NUMBER_TYPES = new Set(["number", "currency", "slider", "scale", "nps", "rating"]);
const TEXT_TYPES = new Set([
  "text", "long_text", "email", "phone_number", "date", "time", "single_choice", "dropdown",
  // a picker's answer is its item's code (T2.10.10)
  "lookup",
]);
export const NOT_APPLICABLE = "na";
// how rules read an "Other" answer's own text (T2.10.2)
export const OTHER = "__other__";

const own = (o: object, k: string) => Object.hasOwn(o, k);

function isEmpty(v: unknown): boolean {
  return (
    v === null ||
    v === undefined ||
    v === "" ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === "object" && !Array.isArray(v) && v !== null && Object.keys(v).length === 0)
  );
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const text = v.replace(BLANKS, "");
    if (NUMBER.test(text)) {
      const n = Number(text);
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

function gridRows(field: LogicField): string[] {
  const rows = field.config?.rows;
  return Array.isArray(rows) ? rows.filter((r): r is string => typeof r === "string") : [];
}

/**
 * An answer as rules see it: null when unanswered; choices and text as
 * strings, several choices as a list; yes/no as true or false; numbers,
 * scales and ratings as numbers ("na" for a scale's N/A); a grid as
 * {row index: column(s)}; a file as true.
 */
/** For a question with an "Other" choice: its own text reads as OTHER. */
function otherReader(field: LogicField): ((v: string) => string) | null {
  if (field.type !== "single_choice" && field.type !== "multi_choice") return null;
  if (!field.config?.allow_other) return null;
  const options = new Set((field.options ?? []).filter((o) => typeof o === "string"));
  return (v) => (options.has(v) ? v : OTHER);
}

export function answerValue(field: LogicField, raw: unknown): unknown {
  const type = field.type;
  if (DISPLAY_TYPES.has(type) || isEmpty(raw)) return null;
  const other = otherReader(field);
  if (TEXT_TYPES.has(type)) {
    if (typeof raw !== "string") return null;
    return other ? other(raw) : raw;
  }
  if (type === "ranking") {
    // the options in order: q.<key>.0 is the one ranked first (T2.10.9)
    const ranked = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
    return ranked.length > 0 ? ranked : null;
  }
  if (type === "multi_choice" || type === "image_choice") {
    if (typeof raw === "string") return type === "image_choice" ? raw : [other ? other(raw) : raw];
    if (Array.isArray(raw)) {
      const chosen = raw.filter((v): v is string => typeof v === "string");
      const read = other ? chosen.map(other) : chosen;
      return read.length > 0 ? read : null;
    }
    return null;
  }
  if (type === "boolean") {
    if (typeof raw === "boolean") return raw;
    if (typeof raw === "string") {
      const text = raw.replace(BLANKS, "").toLowerCase();
      if (text === "true" || text === "false") return text === "true";
    }
    return null;
  }
  if (NUMBER_TYPES.has(type)) {
    if (type === "scale" && raw === NOT_APPLICABLE) return NOT_APPLICABLE;
    return asNumber(raw);
  }
  if (GRID_TYPES.has(type)) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const answers = raw as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    gridRows(field).forEach((row, i) => {
      const value = own(answers, row) ? answers[row] : undefined;
      if (typeof value === "string" && value !== "") out[String(i)] = value;
      else if (Array.isArray(value)) {
        const columns = value.filter((v): v is string => typeof v === "string");
        if (columns.length > 0) out[String(i)] = columns;
      }
    });
    return Object.keys(out).length > 0 ? out : null;
  }
  if (type === "file") {
    // one file, or several (T2.10.6)
    const items = Array.isArray(raw) ? raw : [raw];
    return items.some(
      (v) => typeof v === "object" && v !== null && !Array.isArray(v) &&
        own(v, "file_id") && (v as Record<string, unknown>).file_id != null
    )
      ? true
      : null;
  }
  return ["string", "boolean", "number"].includes(typeof raw) ? raw : null;
}

// ── what rules refer to ─────────────────────────────────────────────────────

export interface Ref {
  kind: "q" | "hidden" | "respondent";
  name: string;
  row?: number;
}

export class DynamicReference extends Error {}
export class UnknownReference extends Error {}

export function parseRef(path: string): Ref {
  const answer = ANSWER_REF.exec(path);
  if (answer) {
    return answer[2] !== undefined
      ? { kind: "q", name: answer[1], row: Number(answer[2]) }
      : { kind: "q", name: answer[1] };
  }
  const hidden = HIDDEN_REF.exec(path);
  if (hidden) return { kind: "hidden", name: hidden[1] };
  const respondent = RESPONDENT_REF.exec(path);
  if (respondent) return { kind: "respondent", name: respondent[1] };
  throw new UnknownReference(path);
}

/** What rules may read about a signed-in respondent: whole-number unit and role ids. */
export function respondentValues(respondent: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof respondent !== "object" || respondent === null || Array.isArray(respondent)) return out;
  for (const k of RESPONDENT_KEYS) {
    const v = (respondent as Record<string, unknown>)[k];
    if (typeof v === "number" && Number.isInteger(v)) out[k] = v;
  }
  return out;
}

/** The rule that makes a question required, or null. */
export function requiredRule(field: LogicField): Rule | null {
  const rule = field.config?.required_if;
  return rule === undefined ? null : rule;
}

/** The questions as respondents answer them: the ones a `required_if` rule makes required, marked. */
export function withRequired<F extends { id: number; is_required: boolean }>(fields: F[], path: Path): F[] {
  return fields.map((f) => (!f.is_required && path.required.has(f.id) ? { ...f, is_required: true } : f));
}

/** What a rule reads, in the order written. Throws DynamicReference or UnknownReference. */
export function references(rule: unknown): Ref[] {
  const found: Ref[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const keys = Object.keys(node);
    if (keys.length !== 1) return;
    const op = keys[0];
    const raw = (node as Record<string, unknown>)[op];
    const args = Array.isArray(raw) ? raw : [raw];
    if (op === "var") {
      const path = args.length > 0 ? args[0] : undefined;
      if (typeof path !== "string") throw new DynamicReference(String(path));
      found.push(parseRef(path));
      args.slice(1).forEach(walk);
      return;
    }
    args.forEach(walk);
  };
  walk(rule);
  return found;
}

// ── routes ──────────────────────────────────────────────────────────────────

export function orderedSections<S extends LogicSection>(sections: S[]): S[] {
  return [...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id - b.id);
}

function legacyLiteral(type: string, key: string): [boolean, unknown] {
  const text = key.trim();
  if (type === "boolean") {
    const lowered = text.toLowerCase();
    if (lowered !== "true" && lowered !== "false") return [false, null];
    return [true, lowered === "true"];
  }
  return [true, text];
}

/** A section's old `branching` (on its first branching question, by order then id) as routes. */
export function legacyRoutes(sectionId: number, fields: LogicField[]): LogicRoute[] {
  const f = fields
    .filter((x) => x.section_id === sectionId && x.branching && Object.keys(x.branching).length > 0 && x.key)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id - b.id)[0];
  if (!f) return [];
  const routes: LogicRoute[] = [];
  for (const [answer, target] of Object.entries(f.branching!)) {
    const [ok, literal] = legacyLiteral(f.type, answer);
    if (ok) routes.push({ when: { "==": [{ var: `q.${f.key}` }, literal as Rule] }, to: target });
  }
  return routes;
}

/** The routes tried after a section: its own, or its old branching. */
export function sectionRoutes(section: LogicSection, fields: LogicField[]): unknown[] {
  if (Array.isArray(section.routes)) return section.routes;
  return legacyRoutes(section.id, fields);
}

// ── the path ────────────────────────────────────────────────────────────────

function safeTruthy(rule: unknown, data: unknown, broken: boolean): boolean {
  try {
    return truthy(evaluateRule(rule, data));
  } catch (err) {
    // a stored rule is checked on save; one that isn't valid shows the
    // question rather than lose it, and never routes
    if (err instanceof RuleError) return broken;
    throw err;
  }
}

const rank = (f: LogicField) => [f.order ?? 0, f.id] as const;

/** The respondent's path through the form for these answers and hidden values. */
export function walk(
  form: { type?: string | null; sections?: LogicSection[] | null; fields: LogicField[] },
  answers: Record<string, unknown> | null | undefined,
  hidden?: Record<string, unknown> | null,
  respondent?: Record<string, unknown> | null,
): Path {
  const given = answers ?? {};
  const respondentData = respondentValues(respondent);
  const isExam = form.type === "exam";
  const hiddenValues: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(hidden ?? {})) hiddenValues[k] = v;
  const fields = form.fields;
  const sections = orderedSections(form.sections ?? []);
  const position = new Map(sections.map((s, i) => [s.id, i]));
  const byKey = new Map<string, LogicField>();
  // keys are unique on save; as in Python, a repeated one names the last field
  for (const f of fields) if (f.key) byKey.set(f.key, f);
  const visited = new Set<number>();
  const memo = new Map<number, boolean>();
  const stack = new Set<number>();

  const sectionPos = (f: LogicField): number => {
    if (sections.length === 0) return 0;
    return f.section_id != null && position.has(f.section_id) ? position.get(f.section_id)! : -1;
  };
  const onPath = (f: LogicField): boolean => {
    if (sections.length === 0 || f.section_id == null || !position.has(f.section_id)) return true;
    return visited.has(f.section_id);
  };
  const value = (key: string, horizon: number): unknown => {
    const f = byKey.get(key);
    if (!f || DISPLAY_TYPES.has(f.type) || sectionPos(f) > horizon) return null;
    if (!shown(f)) return null;
    return answerValue(f, own(given, String(f.id)) ? given[String(f.id)] : undefined);
  };
  const dataFor = (rule: unknown, horizon: number) => {
    const q: Record<string, unknown> = {};
    let refs: Ref[] = [];
    try {
      refs = references(rule);
    } catch {
      refs = [];
    }
    for (const ref of refs) {
      if (ref.kind === "q" && !own(q, ref.name)) q[ref.name] = value(ref.name, horizon);
    }
    return { q, hidden: hiddenValues, respondent: respondentData };
  };
  function shown(f: LogicField): boolean {
    if (!onPath(f)) return false;
    if (memo.has(f.id)) return memo.get(f.id)!;
    if (stack.has(f.id)) return false;
    const rule = f.visible_if;
    let result: boolean;
    if (rule === null || rule === undefined) {
      result = true;
    } else {
      stack.add(f.id);
      result = safeTruthy(rule, dataFor(rule, sectionPos(f)), true);
      stack.delete(f.id);
    }
    memo.set(f.id, result);
    return result;
  }

  const byRank = (key: (f: LogicField) => readonly number[]) =>
    [...fields].sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
      return 0;
    });

  const requiredIds = (ids: Set<number>): Set<number> => {
    const out = new Set<number>();
    if (isExam) return out;
    for (const f of fields) {
      const rule = requiredRule(f);
      if (rule === null || !ids.has(f.id) || DISPLAY_TYPES.has(f.type)) continue;
      if (safeTruthy(rule, dataFor(rule, sectionPos(f)), false)) out.add(f.id);
    }
    return out;
  };

  if (sections.length === 0) {
    const ids = new Set<number>();
    for (const f of byRank(rank)) if (shown(f)) ids.add(f.id);
    return { sections: null, shown: ids, required: requiredIds(ids) };
  }

  const path: number[] = [];
  let i = 0;
  // every step either ends the walk or moves strictly forward
  while (i < sections.length) {
    const section = sections[i];
    visited.add(section.id);
    path.push(section.id);
    let target: SectionTarget | null | undefined = null;
    for (const route of sectionRoutes(section, fields)) {
      if (typeof route !== "object" || route === null || Array.isArray(route)) continue;
      const r = route as Record<string, unknown>;
      const when = own(r, "when") ? r.when : null;
      if (safeTruthy(when, dataFor(when, i), false)) {
        target = (own(r, "to") ? r.to : null) as SectionTarget | null;
        break;
      }
    }
    if (target == null) target = section.next_section_id ?? null;
    if (target === "end") break;
    const j = typeof target === "number" ? position.get(target) : undefined;
    if (j !== undefined && j > i) i = j;
    else i += 1;
  }

  const ids = new Set<number>();
  for (const f of byRank((f) => [sectionPos(f), ...rank(f)])) if (shown(f)) ids.add(f.id);
  return { sections: path, shown: ids, required: requiredIds(ids) };
}

/** The answers a finished response keeps: only those the path showed. */
export function keptAnswers(
  fields: LogicField[],
  answers: Record<string, unknown>,
  path: Path,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const k = String(f.id);
    if (path.shown.has(f.id) && own(answers, k)) out[k] = answers[k];
  }
  return out;
}
