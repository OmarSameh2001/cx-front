// The condition builder's model (T2.3.2, T2.3.3): conditions on earlier
// questions or hidden values, put in groups joined by AND / OR, written as
// rules in the shared format (utils/form/logic.ts reads them).
//
// A set compiles to {"and"|"or": [group, ...]}, a group to
// {"and"|"or": [condition, ...]}, so parseSet can read back exactly what the
// builder wrote. Any other rule (from the API or the assistant) is kept as
// it is and shown as a custom rule.

import type { FormSection, SectionRoute } from "@/dto/form/form";
import { isDisplayType, type FormField } from "@/dto/form/form-field";
import type { Rule } from "@/utils/rules/engine";
import { equal } from "@/utils/rules/engine";
import { legacyRoutes, orderedSections, references, NOT_APPLICABLE, OTHER } from "./logic";

export type Join = "and" | "or";

export type Op =
  | "answered"
  | "not_answered"
  | "eq"
  | "neq"
  | "contains"
  | "not_contains"
  | "any_of"
  | "none_of"
  | "all_of"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "between"
  | "yes"
  | "no"
  | "na";

// "respondent": the signed-in respondent's unit or role, from their token (T2.11.13)
export type RespondentName = "unit" | "role";
export type Source =
  | { kind: "q"; key: string; row?: number }
  | { kind: "hidden"; name: string }
  | { kind: "respondent"; name: RespondentName }
  // something only the caller knows (OtherSource), by its whole path
  | { kind: "path"; path: string };

export interface Condition {
  source: Source;
  op: Op;
  // one value (text, number, option), a list (any of), or [low, high] (between)
  value?: unknown;
}

export interface Group {
  join: Join;
  conditions: Condition[];
}

export interface ConditionSet {
  join: Join;
  groups: Group[];
}

/** How a source's answers are compared, which picks the operators and the value input. */
export type ValueKind =
  | "text"
  | "choice"
  | "multi"
  | "boolean"
  | "number"
  | "date"
  | "time"
  | "file"
  | "hidden"
  | "unit"
  | "role";

/** Something a rule may read besides a form's answers and hidden values: a
 * workflow's rules read the score, the requester's unit, earlier decisions...
 * (components/workflow/settings/sources.ts). */
export interface OtherSource {
  /** what `var` holds, e.g. "submission.score" */
  path: string;
  label: string;
  kind: ValueKind;
  /** the values it can have, for the kinds "choice" and "multi" */
  choices?: { value: string; label: string }[];
}

/** Which paths besides q.* and hidden.* a rule may read. With it,
 * respondent.* isn't one of them: only a form's own rules read that. */
export type ReadsPath = (path: string) => boolean;

const TEXT_INPUT_TYPES = new Set(["text", "long_text", "email", "phone_number", "lookup"]);
const NUMBER_TYPES = new Set(["number", "currency", "slider", "scale", "nps", "rating"]);

export function valueKind(field: Pick<FormField, "type" | "config">, row?: number): ValueKind | null {
  const t = field.type;
  if (isDisplayType(t)) return null;
  if (TEXT_INPUT_TYPES.has(t)) return "text";
  if (t === "single_choice" || t === "dropdown") return "choice";
  if (t === "image_choice") return field.config?.multiple ? "multi" : "choice";
  if (t === "multi_choice") return "multi";
  // which options were ranked; a place (q.<key>.<n>) reads one option
  if (t === "ranking") return row == null ? "multi" : "choice";
  if (t === "boolean") return "boolean";
  if (NUMBER_TYPES.has(t)) return "number";
  if (t === "date") return "date";
  if (t === "time") return "time";
  if (t === "file") return "file";
  if (t === "likert" || t === "choice_grid") return row == null ? null : "choice";
  if (t === "checkbox_grid") return row == null ? null : "multi";
  return null;
}

const OPS: Record<ValueKind, Op[]> = {
  text: ["eq", "neq", "contains", "not_contains", "answered", "not_answered"],
  choice: ["eq", "neq", "any_of", "none_of", "answered", "not_answered"],
  multi: ["any_of", "all_of", "none_of", "answered", "not_answered"],
  boolean: ["yes", "no", "answered", "not_answered"],
  number: ["eq", "neq", "lt", "lte", "gt", "gte", "between", "answered", "not_answered"],
  date: ["eq", "neq", "lt", "gt", "between", "answered", "not_answered"],
  time: ["eq", "neq", "lt", "gt", "between", "answered", "not_answered"],
  file: ["answered", "not_answered"],
  hidden: ["eq", "neq", "contains", "not_contains", "answered", "not_answered"],
  // ids of the organisation's units and roles
  unit: ["eq", "neq", "answered", "not_answered"],
  role: ["eq", "neq", "answered", "not_answered"],
};

/** The kinds whose value is an id picked from a list of units or roles. */
export const isIdKind = (kind: ValueKind): kind is "unit" | "role" => kind === "unit" || kind === "role";

export function opsFor(kind: ValueKind, field?: Pick<FormField, "type" | "config">): Op[] {
  const ops = OPS[kind];
  // a scale that allows N/A can be asked about it
  if (field?.type === "scale" && field.config?.allow_na) return [...ops.slice(0, -2), "na", ...ops.slice(-2)];
  return ops;
}

/** The value an operator needs: none, one, a list, or two (between). */
export function valueShape(op: Op): "none" | "one" | "list" | "range" {
  if (["answered", "not_answered", "yes", "no", "na"].includes(op)) return "none";
  if (["any_of", "none_of", "all_of"].includes(op)) return "list";
  if (op === "between") return "range";
  return "one";
}

/** The value a condition starts with when its operator changes. */
export function defaultValue(op: Op, kind: ValueKind, options: string[]): unknown {
  const shape = valueShape(op);
  if (shape === "none") return undefined;
  if (shape === "list") return [];
  if (shape === "range") return kind === "number" ? [0, 10] : ["", ""];
  if (kind === "number") return 0;
  if (kind === "choice") return options[0] ?? "";
  return "";
}

// ── a condition to start from ──────────────────────────────────────────────

export function optionsOf(field: FormField | undefined, row?: number): string[] {
  if (!field) return [];
  if (row != null) return field.type === "ranking" ? (field.options ?? []).filter((o) => o !== "") : field.config?.columns ?? [];
  if (field.type === "boolean") return [];
  const options = (field.options ?? []).filter((o) => o !== "");
  // an "Other" answer reads as OTHER in rules (T2.10.2)
  const other = (field.type === "single_choice" || field.type === "multi_choice") && field.config?.allow_other;
  return other ? [...options, OTHER] : options;
}

export function kindOf(source: Source, field?: FormField, other?: OtherSource): ValueKind {
  if (source.kind === "hidden") return "hidden";
  if (source.kind === "path") return other?.kind ?? "text";
  if (source.kind === "respondent") return source.name;
  return (field && valueKind(field, source.kind === "q" ? source.row : undefined)) ?? "text";
}

export function conditionFor(source: Source, field?: FormField, ids: number[] = [], other?: OtherSource): Condition {
  // a grid is asked about one row at a time
  const s: Source =
    source.kind === "q" && field && ["likert", "choice_grid", "checkbox_grid"].includes(field.type)
      ? { ...source, row: source.row ?? 0 }
      : source;
  const kind = kindOf(s, field, other);
  const op = opsFor(kind, field)[0];
  // a unit or role starts on the first one listed
  if (isIdKind(kind)) return { source: s, op, value: ids[0] ?? 0 };
  const options = other?.choices?.map((c) => c.value) ?? optionsOf(field, s.kind === "q" ? s.row : undefined);
  return { source: s, op, value: defaultValue(op, kind, options) };
}

/** A first condition: on the question just before (the likeliest to depend
 * on), else on the first hidden field; null when there is nothing to read. */
export function starterCondition(
  questions: FormField[],
  hiddenFields: { key: string }[],
  ids?: number[],
  respondent = false,
): Condition | null {
  const last = questions.at(-1);
  if (last) return conditionFor({ kind: "q", key: last.key }, last);
  const hidden = hiddenFields[0];
  if (hidden) return conditionFor({ kind: "hidden", name: hidden.key });
  // nothing earlier to read: the respondent's unit, where the rule may
  return respondent ? conditionFor({ kind: "respondent", name: "unit" }, undefined, ids) : null;
}

/** A rule holding just `starterCondition`, or null. */
export function starterRule(
  questions: FormField[],
  hiddenFields: { key: string }[],
  ids?: number[],
  respondent = false,
): Rule | null {
  const c = starterCondition(questions, hiddenFields, ids, respondent);
  return c ? compileSet({ join: "and", groups: [{ join: "and", conditions: [c] }] }) : null;
}

// ── compile ─────────────────────────────────────────────────────────────────

function pathOf(source: Source): string {
  if (source.kind === "hidden") return `hidden.${source.name}`;
  if (source.kind === "respondent") return `respondent.${source.name}`;
  if (source.kind === "path") return source.path;
  return source.row != null ? `q.${source.key}.${source.row}` : `q.${source.key}`;
}

export function compileCondition(c: Condition): Rule {
  const a = { var: pathOf(c.source) };
  const v = c.value as Rule;
  switch (c.op) {
    case "answered":
      return { not: { empty: a } };
    case "not_answered":
      return { empty: a };
    case "eq":
      return { "==": [a, v] };
    case "neq":
      return { "!=": [a, v] };
    case "contains":
      return { in: [{ lower: v }, { lower: a }] };
    case "not_contains":
      return { not: { in: [{ lower: v }, { lower: a }] } };
    case "any_of":
      return { any_of: [a, Array.isArray(v) ? v : []] };
    case "none_of":
      return { not: { any_of: [a, Array.isArray(v) ? v : []] } };
    case "all_of":
      return { all_of: [a, Array.isArray(v) ? v : []] };
    case "lt":
      return { "<": [a, v] };
    case "lte":
      return { "<=": [a, v] };
    case "gt":
      return { ">": [a, v] };
    case "gte":
      return { ">=": [a, v] };
    case "between": {
      const [low, high] = Array.isArray(v) ? v : [null, null];
      return { "<=": [low as Rule, a, high as Rule] };
    }
    case "yes":
      return { "==": [a, true] };
    case "no":
      return { "==": [a, false] };
    case "na":
      return { "==": [a, NOT_APPLICABLE] };
  }
}

export function compileSet(set: ConditionSet): Rule | null {
  const groups = set.groups.filter((g) => g.conditions.length > 0);
  if (groups.length === 0) return null;
  return { [set.join]: groups.map((g) => ({ [g.join]: g.conditions.map(compileCondition) })) };
}

// ── parse back ──────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;

function single(node: unknown): [string, unknown[]] | null {
  if (typeof node !== "object" || node === null || Array.isArray(node)) return null;
  const keys = Object.keys(node);
  if (keys.length !== 1) return null;
  const raw = (node as Obj)[keys[0]];
  return [keys[0], Array.isArray(raw) ? raw : [raw]];
}

function sourceOf(node: unknown, reads?: ReadsPath): Source | null {
  const op = single(node);
  if (!op || op[0] !== "var" || op[1].length !== 1 || typeof op[1][0] !== "string") return null;
  if (reads?.(op[1][0])) return { kind: "path", path: op[1][0] };
  try {
    const [ref] = references(node);
    if (ref.kind === "respondent" && reads) return null;
    if (ref.kind === "respondent") return { kind: "respondent", name: ref.name as RespondentName };
    return ref.kind === "hidden"
      ? { kind: "hidden", name: ref.name }
      : ref.row != null
        ? { kind: "q", key: ref.name, row: ref.row }
        : { kind: "q", key: ref.name };
  } catch {
    return null;
  }
}

const isLiteral = (v: unknown) =>
  v === null || ["string", "number", "boolean"].includes(typeof v);
const isLiteralList = (v: unknown) => Array.isArray(v) && v.every(isLiteral);

function lowerOf(node: unknown): unknown | undefined {
  const op = single(node);
  return op && op[0] === "lower" && op[1].length === 1 ? op[1][0] : undefined;
}

function parseContains(node: unknown, reads?: ReadsPath): Condition | null {
  const op = single(node);
  if (!op || op[0] !== "in" || op[1].length !== 2) return null;
  const value = lowerOf(op[1][0]);
  const inner = lowerOf(op[1][1]);
  const source = inner === undefined ? null : sourceOf(inner, reads);
  if (!source || typeof value !== "string") return null;
  return { source, op: "contains", value };
}

export function parseCondition(node: unknown, reads?: ReadsPath): Condition | null {
  const op = single(node);
  if (!op) return null;
  const [name, args] = op;
  if (name === "not" && args.length === 1) {
    const inner = single(args[0]);
    if (inner?.[0] === "empty" && inner[1].length === 1) {
      const source = sourceOf(inner[1][0], reads);
      return source && { source, op: "answered" };
    }
    if (inner?.[0] === "any_of") {
      const c = parseCondition(args[0], reads);
      return c && c.op === "any_of" ? { ...c, op: "none_of" } : null;
    }
    const contains = parseContains(args[0], reads);
    return contains && { ...contains, op: "not_contains" };
  }
  if (name === "empty" && args.length === 1) {
    const source = sourceOf(args[0], reads);
    return source && { source, op: "not_answered" };
  }
  if (name === "in") return parseContains(node, reads);
  if ((name === "any_of" || name === "all_of") && args.length === 2) {
    const source = sourceOf(args[0], reads);
    return source && isLiteralList(args[1]) ? { source, op: name, value: args[1] } : null;
  }
  if (name === "<=" && args.length === 3) {
    const source = sourceOf(args[1], reads);
    return source && isLiteral(args[0]) && isLiteral(args[2])
      ? { source, op: "between", value: [args[0], args[2]] }
      : null;
  }
  const binary: Record<string, Op> = { "==": "eq", "!=": "neq", "<": "lt", "<=": "lte", ">": "gt", ">=": "gte" };
  if (name in binary && args.length === 2) {
    const source = sourceOf(args[0], reads);
    if (!source || !isLiteral(args[1])) return null;
    if (name === "==" && args[1] === true) return { source, op: "yes" };
    if (name === "==" && args[1] === false) return { source, op: "no" };
    if (name === "==" && args[1] === NOT_APPLICABLE && source.kind === "q") {
      // "na" reads the same as text; the field's type tells them apart
      return { source, op: "eq", value: NOT_APPLICABLE };
    }
    return { source, op: binary[name], value: args[1] };
  }
  return null;
}

/** The builder's view of a rule, or null when it isn't one the builder wrote.
 * `reads`: which other paths the rule may read, where it isn't a form's own. */
export function parseSet(rule: unknown, reads?: ReadsPath): ConditionSet | null {
  const top = single(rule);
  if (!top || (top[0] !== "and" && top[0] !== "or")) return null;
  const groups: Group[] = [];
  for (const g of top[1]) {
    const inner = single(g);
    if (!inner || (inner[0] !== "and" && inner[0] !== "or")) return null;
    const conditions: Condition[] = [];
    for (const c of inner[1]) {
      const parsed = parseCondition(c, reads);
      if (!parsed) return null;
      conditions.push(parsed);
    }
    groups.push({ join: inner[0] as Join, conditions });
  }
  const set: ConditionSet = { join: top[0] as Join, groups };
  // only what compiles back to the very same rule
  return equal(compileSet(set), rule) ? set : null;
}

/** "na" conditions on a scale read as eq "na": show them as the N/A choice. */
export function displayOp(c: Condition, field?: Pick<FormField, "type">): Op {
  return c.op === "eq" && c.value === NOT_APPLICABLE && field?.type === "scale" ? "na" : c.op;
}

export function emptySet(): ConditionSet {
  return { join: "and", groups: [{ join: "and", conditions: [] }] };
}

// ── what a rule may read ───────────────────────────────────────────────────

/** Questions in the order rules are checked against: by section, then order. */
export function rankedFields(sections: FormSection[], fields: FormField[]): FormField[] {
  const position = new Map(orderedSections(sections).map((s, i) => [s.id, i]));
  const pos = (f: FormField) =>
    sections.length === 0 ? 0 : f.section_id != null && position.has(f.section_id) ? position.get(f.section_id)! : -1;
  return fields
    .map((f, i) => ({ f, i }))
    .sort((a, b) => pos(a.f) - pos(b.f) || a.f.order - b.f.order || a.i - b.i)
    .map((x) => x.f);
}

/** The questions a rule on `field` may read: those before it. */
export function readableBefore(sections: FormSection[], fields: FormField[], field: FormField): FormField[] {
  const ranked = rankedFields(sections, fields);
  const at = ranked.findIndex((f) => f.id === field.id);
  return ranked.slice(0, Math.max(0, at)).filter((f) => !isDisplayType(f.type));
}

/** The questions a section's routes may read: its own and earlier sections'. */
export function readableForSection(sections: FormSection[], fields: FormField[], sectionId: number): FormField[] {
  const ordered = orderedSections(sections);
  const here = ordered.findIndex((s) => s.id === sectionId);
  const position = new Map(ordered.map((s, i) => [s.id, i]));
  return rankedFields(sections, fields).filter((f) => {
    if (isDisplayType(f.type)) return false;
    const p = f.section_id != null && position.has(f.section_id) ? position.get(f.section_id)! : -1;
    return p <= here;
  });
}

/** True when every question and hidden value the rule reads is allowed. */
export function readsOnly(rule: unknown, readable: FormField[], hiddenKeys: Set<string>): boolean {
  try {
    const keys = new Set(readable.map((f) => f.key));
    return references(rule).every((ref) =>
      ref.kind === "respondent" ? true : ref.kind === "hidden" ? hiddenKeys.has(ref.name) : keys.has(ref.name),
    );
  } catch {
    return false;
  }
}

// ── keeping logic valid while the form changes ─────────────────────────────

/** Old branching (on questions) as its sections' routes; the builder edits only routes. */
export function withRoutes(
  sections: FormSection[],
  fields: FormField[],
): { sections: FormSection[]; fields: FormField[] } {
  // the editor's ids aren't numbers; the order they came in stands for them
  const asLogic = fields.map((f, i) => ({
    id: i, key: f.key, type: f.type, order: f.order, section_id: f.section_id, branching: f.branching,
  }));
  const nextSections = sections.map((s) => {
    if (Array.isArray(s.routes)) return s;
    const legacy = legacyRoutes(s.id, asLogic);
    return legacy.length > 0 ? { ...s, routes: legacy as SectionRoute[] } : s;
  });
  const nextFields = fields.some((f) => f.branching)
    ? fields.map((f) => (f.branching ? { ...f, branching: undefined } : f))
    : fields;
  return { sections: nextSections, fields: nextFields };
}

/**
 * Drops rules the backend would refuse, on questionnaires and exams alike
 * (T2.10.23): rules reading questions that no longer come before them (moved, deleted) or hidden fields no
 * longer declared, and routes to sections that are gone or no longer later.
 */
export function sanitizeLogic(
  sections: FormSection[],
  fields: FormField[],
  hiddenKeys: Set<string>,
): { sections: FormSection[]; fields: FormField[]; changed: boolean } {
  let changed = false;
  const nextFields = fields.map((f) => {
    let next = f;
    if (f.visible_if != null && !readsOnly(f.visible_if, readableBefore(sections, fields, f), hiddenKeys)) {
      changed = true;
      next = { ...next, visible_if: null };
    }
    const requiredIf = f.config?.required_if;
    if (requiredIf != null && !readsOnly(requiredIf, readableBefore(sections, fields, f), hiddenKeys)) {
      changed = true;
      next = { ...next, config: { ...f.config, required_if: null } };
    }
    return next;
  });
  const ordered = orderedSections(sections);
  const position = new Map(ordered.map((s, i) => [s.id, i]));
  const nextSections = sections.map((s) => {
    const routes = s.routes ?? [];
    if (routes.length === 0) return s;
    const here = position.get(s.id)!;
    const readable = readableForSection(sections, fields, s.id);
    const kept = routes.filter(
      (r) =>
        (r.to === "end" || (position.has(r.to) && position.get(r.to)! > here)) &&
        readsOnly(r.when, readable, hiddenKeys),
    );
    if (kept.length === routes.length) return s;
    changed = true;
    return { ...s, routes: kept.length > 0 ? kept : null };
  });
  const nextNext = nextSections.map((s) => {
    const target = s.next_section_id ?? null;
    if (target == null || target === "end") return s;
    if (position.has(target) && position.get(target)! > position.get(s.id)!) return s;
    changed = true;
    return { ...s, next_section_id: null };
  });
  return { sections: nextNext, fields: nextFields, changed };
}

/** Where a question's key is read by another question's rule or a route. */
export function isReadByRules(key: string, sections: FormSection[], fields: FormField[]): boolean {
  const reads = (rule: unknown) => {
    try {
      return references(rule).some((r) => r.kind === "q" && r.name === key);
    } catch {
      return false;
    }
  };
  return (
    fields.some((f) => f.visible_if != null && reads(f.visible_if)) ||
    fields.some((f) => f.config?.required_if != null && reads(f.config.required_if)) ||
    sections.some((s) => (s.routes ?? []).some((r) => reads(r.when)))
  );
}
