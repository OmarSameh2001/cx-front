import type { FieldType, SourceField, Value } from "@/dto/visualisation/dashboard";
import type { JsonValue, Rule } from "@/utils/rules/engine";
import { dayOf } from "./format";

// A chart's own filter (T3.8.8): the editor shows it as rows of field,
// operator and value, all joined by "and". It is stored as a rule in the
// shared format. What the rows can't show is kept as it is, as a row of its
// own that can only be removed.

export type Operator = "any_of" | "none_of" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "empty" | "not_empty";

export interface ConditionRow {
  kind: "condition";
  field: string;
  op: Operator;
  // a list for any_of and none_of, nothing for empty and not_empty
  value: Value | Value[];
}
export interface KeptRow {
  kind: "kept";
  rule: Rule;
}
export type FilterRow = ConditionRow | KeptRow;

const LISTS: Operator[] = ["any_of", "none_of"];
const COMPARISONS: Operator[] = ["==", "!=", "<", "<=", ">", ">="];
const EMPTINESS: Operator[] = ["empty", "not_empty"];

/** What can be asked of a field, in the order it is offered. */
export function operatorsFor(field: Pick<SourceField, "field" | "type" | "options">): Operator[] {
  // a response always has these
  const always = field.field === "submitted_at" || field.field === "status";
  const emptiness = always ? [] : EMPTINESS;
  switch (field.type) {
    case "number":
      return [...COMPARISONS, ...emptiness];
    case "date":
      return [">=", "<=", ...emptiness];
    case "boolean":
      return ["==", ...emptiness];
    case "text":
      return ["==", "!=", ...emptiness];
    case "choice":
      return field.options && field.options.length > 0 ? [...LISTS, ...emptiness] : emptiness;
    default:
      return [...LISTS, ...emptiness];
  }
}

export const takesList = (op: Operator) => LISTS.includes(op);
export const takesNothing = (op: Operator) => EMPTINESS.includes(op);

const isLiteral = (v: unknown): v is string | number | boolean =>
  typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

/** Whether a value is one the field can be compared with. */
export function fits(type: FieldType, value: unknown): boolean {
  switch (type) {
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "date":
      return dayOf(value) !== null;
    case "boolean":
      return typeof value === "boolean";
    case "unit":
    case "branch":
    case "employee":
      return typeof value === "number" && Number.isInteger(value);
    case "status":
      return value === "submitted" || value === "late";
    case "choice":
      return typeof value === "string";
    case "text":
      return typeof value === "string" && value !== "";
  }
}

/** Whether the row says something yet: one being filled in isn't sent. */
export function isComplete(row: FilterRow, field: Pick<SourceField, "field" | "type" | "options"> | undefined): boolean {
  if (row.kind === "kept") return true;
  if (!field || !operatorsFor(field).includes(row.op)) return false;
  if (takesNothing(row.op)) return true;
  if (takesList(row.op)) return Array.isArray(row.value) && row.value.length > 0 && row.value.every((v) => fits(field.type, v));
  return !Array.isArray(row.value) && fits(field.type, row.value);
}

function ruleOf(row: FilterRow): Rule {
  if (row.kind === "kept") return row.rule;
  const variable = { var: row.field };
  const value = row.value as JsonValue;
  switch (row.op) {
    case "empty":
      return { empty: [variable] };
    case "not_empty":
      return { not: [{ empty: [variable] }] };
    case "any_of":
      return { any_of: [variable, value] };
    case "none_of":
      return { not: [{ any_of: [variable, value] }] };
    default:
      return { [row.op]: [variable, value] };
  }
}

export function rowsToRule(rows: FilterRow[]): Rule | null {
  if (rows.length === 0) return null;
  // one condition that couldn't be shown is the rule it was, not a part of another
  if (rows.length === 1 && rows[0].kind === "kept") return rows[0].rule;
  return { and: rows.map(ruleOf) };
}

/** The operator and its arguments, or null when this isn't one operation. */
function operation(rule: unknown): [string, unknown[]] | null {
  if (rule === null || typeof rule !== "object" || Array.isArray(rule)) return null;
  const keys = Object.keys(rule);
  if (keys.length !== 1) return null;
  const args = (rule as Record<string, unknown>)[keys[0]];
  return [keys[0], Array.isArray(args) ? args : [args]];
}

function variableOf(rule: unknown): string | null {
  const found = operation(rule);
  // with a second argument it has a default, which a row doesn't show
  return found && found[0] === "var" && found[1].length === 1 && typeof found[1][0] === "string" ? found[1][0] : null;
}

function conditionOf(rule: unknown): ConditionRow | null {
  const found = operation(rule);
  if (!found) return null;
  const [op, args] = found;
  if (op === "not" && args.length === 1) {
    const inner = conditionOf(args[0]);
    if (inner?.op === "any_of") return { ...inner, op: "none_of" };
    if (inner?.op === "empty") return { ...inner, op: "not_empty" };
    return null;
  }
  const field = variableOf(args[0]);
  if (field === null) return null;
  if (op === "empty") return args.length === 1 ? { kind: "condition", field, op, value: null } : null;
  if (args.length !== 2) return null;
  const value = args[1];
  if (op === "any_of") {
    return Array.isArray(value) && value.every(isLiteral) ? { kind: "condition", field, op, value: value as Value[] } : null;
  }
  return COMPARISONS.includes(op as Operator) && isLiteral(value) ? { kind: "condition", field, op: op as Operator, value } : null;
}

/** A stored condition as a row its field's controls can show, or null. */
function shownRow(rule: unknown, fields: SourceField[]): ConditionRow | null {
  const row = conditionOf(rule);
  const field = row && fields.find((f) => f.field === row.field);
  if (!row || !field) return null;
  const operators = operatorsFor(field);
  // "is A" of one answer is "is any of A": a response has one, or none
  const list = row.op === "==" ? "any_of" : row.op === "!=" ? "none_of" : null;
  const same = list && !field.multiple && !operators.includes(row.op) && operators.includes(list)
    ? { ...row, op: list as Operator, value: [row.value as Value] }
    : row;
  return isComplete(same, field) ? same : null;
}

/** The rows of a stored rule. Nothing of it is lost: rowsToRule() says the same again. */
export function ruleToRows(rule: Rule | null | undefined, fields: SourceField[]): FilterRow[] {
  if (rule === null || rule === undefined) return [];
  const found = operation(rule);
  const parts = found && found[0] === "and" ? found[1] : [rule];
  return parts.map((part) => shownRow(part, fields) ?? { kind: "kept", rule: part as Rule });
}
