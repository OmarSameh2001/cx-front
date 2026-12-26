import type { RuleFields } from "@/dto/workflow/document";
import { equal, type Rule } from "@/utils/rules/engine";

// The trigger's mapped fields (config.fields): what each one takes its value
// from, read from its rule and written back as one. The number of working
// days between two answers is worked out here once, so that later conditions
// just compare it: "more than 3 working days".

export type Mapping =
  // row: of a grid, or a place in a ranking
  | { kind: "question"; key: string; row?: number }
  | { kind: "hidden"; name: string }
  | { kind: "score" }
  // both days included, on the organisation's calendar; null: not chosen yet
  | { kind: "working_days"; from: string | null; to: string | null }
  // from one date to the other: the same day is 0
  | { kind: "days"; from: string | null; to: string | null }
  | { kind: "fixed"; value: string | number | boolean }
  // nothing chosen yet
  | { kind: "none" }
  // any other rule, kept as it is
  | { kind: "custom"; rule: Rule };
export type MappingKind = Mapping["kind"];

export const MAX_FIELDS = 50;
const MAX_NAME = 40;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const ANSWER = /^q\.([A-Za-z0-9_-]{1,32})(?:\.(0|[1-9][0-9]{0,2}))?$/;
const HIDDEN = /^hidden\.([a-z][a-z0-9_]{0,39})$/;
const BETWEEN = { working_days: "working_days_between", days: "days_between" } as const;

const dateRule = (key: string | null): Rule => (key === null ? null : { var: `q.${key}` });

export function compileMapping(mapping: Mapping): Rule {
  switch (mapping.kind) {
    case "question":
      return { var: mapping.row === undefined ? `q.${mapping.key}` : `q.${mapping.key}.${mapping.row}` };
    case "hidden":
      return { var: `hidden.${mapping.name}` };
    case "score":
      return { var: "submission.score" };
    case "working_days":
    case "days":
      return { [BETWEEN[mapping.kind]]: [dateRule(mapping.from), dateRule(mapping.to)] };
    case "fixed":
      return mapping.value;
    case "none":
      return null;
    case "custom":
      return mapping.rule;
  }
}

function pathOf(rule: unknown): string | null {
  if (typeof rule !== "object" || rule === null || Array.isArray(rule)) return null;
  const path = (rule as Record<string, unknown>).var;
  return typeof path === "string" ? path : null;
}

/** The question a date is taken from: null for none yet, undefined for anything else. */
function dateKey(rule: unknown): string | null | undefined {
  if (rule === null) return null;
  const found = ANSWER.exec(pathOf(rule) ?? "");
  return found && found[2] === undefined ? found[1] : undefined;
}

function read(rule: Rule): Mapping | null {
  if (rule === null) return { kind: "none" };
  if (typeof rule !== "object") return { kind: "fixed", value: rule };
  if (Array.isArray(rule)) return null;
  const path = pathOf(rule);
  if (path !== null) {
    if (path === "submission.score") return { kind: "score" };
    const hidden = HIDDEN.exec(path);
    if (hidden) return { kind: "hidden", name: hidden[1] };
    const answer = ANSWER.exec(path);
    if (!answer) return null;
    return answer[2] === undefined
      ? { kind: "question", key: answer[1] }
      : { kind: "question", key: answer[1], row: Number(answer[2]) };
  }
  for (const kind of ["working_days", "days"] as const) {
    const dates = rule[BETWEEN[kind]];
    if (!Array.isArray(dates) || dates.length !== 2) continue;
    const [from, to] = dates.map(dateKey);
    if (from !== undefined && to !== undefined) return { kind, from, to };
  }
  return null;
}

/** What a field is set to; a rule not written here is "custom". */
export function parseMapping(rule: Rule): Mapping {
  const mapping = read(rule);
  return mapping && equal(compileMapping(mapping), rule) ? mapping : { kind: "custom", rule };
}

// ── names ──────────────────────────────────────────────────────────────────

/** What was typed, as a name the API takes: "" when nothing of it can be kept. */
export function cleanName(typed: string): string {
  return typed.trimStart().replace(/[\s.-]+/g, "_").replace(/[^A-Za-z0-9_]/g, "").replace(/^[^A-Za-z]+/, "").slice(0, MAX_NAME);
}

export function nameProblem(name: string, others: string[]): "empty" | "invalid" | "taken" | null {
  if (name === "") return "empty";
  if (!NAME.test(name)) return "invalid";
  return others.includes(name) ? "taken" : null;
}

/** `base`, or `base_2`, `base_3`... when it is taken. */
export function freeName(fields: RuleFields, base: string): string {
  let name = base;
  for (let n = 2; Object.hasOwn(fields, name); n++) name = `${base}_${n}`;
  return name;
}

/** The fields with one renamed, set to another rule or (null) removed, in the order they were. */
export function changeField(fields: RuleFields, name: string, next: { name: string; rule: Rule } | null): RuleFields {
  return Object.fromEntries(
    Object.entries(fields).flatMap(([n, rule]) => (n !== name ? [[n, rule]] : next ? [[next.name, next.rule]] : [])),
  );
}
