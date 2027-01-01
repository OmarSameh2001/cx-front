import { tableRunOf, type WorkflowNode } from "@/dto/workflow/document";
import type { Rule } from "@/utils/rules/engine";

// The `var` paths of a workflow's rules besides q.* and hidden.* (cx-api
// modules/workflows/context.py says what each one holds).

// what the rule editor offers as a source of a condition
const CONDITION_PATHS = new Set([
  "submission.score", "submission.status", "submission.attempt_number",
  "requester.unit", "requester.role", "subject.id", "subject.unit", "unit.id", "unit.type",
]);
const FIELD = /^fields\.([A-Za-z][A-Za-z0-9_]{0,39})$/;
const OUTCOME = /^decisions\.[A-Za-z0-9_-]{1,40}\.outcome$/;

// an answer to the form of a form step, or one row of it
const STEP_ANSWER = /^forms\.[A-Za-z0-9_-]{1,40}\.[A-Za-z0-9_-]{1,32}(?:\.(?:0|[1-9][0-9]{0,2}))?$/;

// a column of the row of a table step, or of the row one of its links names
const ROW = /^rows\.[A-Za-z0-9_-]{1,40}\.[A-Za-z][A-Za-z0-9_]{0,39}(?:\.[A-Za-z][A-Za-z0-9_]{0,39})?$/;

/** Whether the rule editor can show a condition on this path. By its form
 * alone: a field or a step that is gone still shows, as one to replace. */
export const readsPath = (path: string) =>
  CONDITION_PATHS.has(path) || FIELD.test(path) || OUTCOME.test(path) || STEP_ANSWER.test(path) || ROW.test(path);

/** Every path a rule reads that is written out, not worked out. */
export function pathsOf(rule: unknown): string[] {
  const found = new Set<string>();
  const waiting: unknown[] = [rule];
  while (waiting.length > 0) {
    const node = waiting.pop();
    if (Array.isArray(node)) waiting.push(...node);
    else if (typeof node === "object" && node !== null) {
      for (const [op, raw] of Object.entries(node)) {
        const first = Array.isArray(raw) ? raw[0] : raw;
        if (op === "var" && typeof first === "string") found.add(first);
        waiting.push(raw);
      }
    }
  }
  return [...found];
}

/** The rules of a node, as checks.py lists them. */
export function rulesOf(node: WorkflowNode): (Rule | null)[] {
  switch (node.type) {
    case "trigger":
      return [node.config.filter, ...Object.values(node.config.fields)];
    case "condition":
      return node.config.branches.map((b) => b.when);
    case "notify":
      return Object.values(node.config.params);
    case "wait":
      return [node.config.until];
    case "sub_workflow":
      return Object.values(node.config.inputs);
    case "action": {
      const run = tableRunOf(node);
      if (!run) return [];
      return [
        ...(run.action !== "table.insert_row" ? [run.match?.value ?? null] : []),
        ...(run.action !== "table.find_row" ? Object.values(run.values ?? {}) : []),
      ];
    }
    default:
      return [];
  }
}

/** The mapped fields a node's rules read. */
export function fieldsReadBy(node: WorkflowNode): Set<string> {
  const names = rulesOf(node).flatMap(pathsOf).map((path) => FIELD.exec(path)?.[1]);
  return new Set(names.filter((n): n is string => n !== undefined));
}
