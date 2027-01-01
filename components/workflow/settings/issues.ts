import { tableRunOf, type PersonRule, type TableAction, type WorkflowNode } from "@/dto/workflow/document";
import { columnKeys, type Tables } from "./row-values";
import type { WorkflowIssue } from "@/dto/workflow/workflow";

// Where in the panel an issue shows. Each setting has an anchor, the dotted
// path of what it sets; an issue goes to the closest one: its own path, or
// the longest one that leads to it.

function people(path: string, rules: PersonRule[]): string[] {
  return [path, ...rules.flatMap((rule, i) => person(`${path}.${i}`, rule))];
}

function person(path: string, rule: PersonRule): string[] {
  if (rule.kind === "role") return [path, `${path}.role_id`, `${path}.unit_id`];
  if (rule.kind === "unit_head") return [path, `${path}.unit_id`];
  if (rule.kind === "employee") return [path, `${path}.employee_id`];
  return [path];
}

function deadline(config: Extract<WorkflowNode, { type: "approval" | "task" | "form" }>["config"]): string[] {
  const at = "config.deadline";
  const escalation = config.deadline?.escalation;
  if (!config.deadline) return [at];
  const parts = [at, `${at}.amount`, `${at}.clock`, `${at}.remind_at_percent`, `${at}.escalation`];
  if (escalation?.kind === "notify") return [...parts, ...people(`${at}.escalation.recipients`, escalation.recipients)];
  if (escalation?.kind === "reassign") return [...parts, ...person(`${at}.escalation.to`, escalation.to)];
  return parts;
}

/** As table-settings.tsx shows them: a table that isn't read has no columns. */
function tableStep(run: TableAction, tables: Tables): string[] {
  const parts = ["config.run.action", "config.run.table_id"];
  const table = run.table_id === null ? undefined : tables[run.table_id];
  if (typeof table !== "object") return parts;
  if (run.action !== "table.insert_row") parts.push("config.run.match.column", "config.run.match.value");
  if (run.action !== "table.find_row") {
    parts.push("config.run.values", ...columnKeys(table, run.values ?? {}).map((key) => `config.run.values.${key}`));
  }
  return parts;
}

/** The anchors node-settings.tsx shows for this node. */
export function anchorsOf(node: WorkflowNode, tables: Tables): string[] {
  switch (node.type) {
    case "trigger":
      return [
        "name", "config.events", "config.form_id", "config.filter", "config.fields",
        ...Object.keys(node.config.fields).map((name) => `config.fields.${name}`),
      ];
    case "condition":
      return [
        "name", "config.branches",
        ...node.config.branches.flatMap((_, i) => [`config.branches.${i}.label`, `config.branches.${i}.when`]),
      ];
    case "approval":
      return [
        "name", ...people("config.approvers", node.config.approvers), "config.mode", "config.on_reject",
        "config.comment_required_on_reject", ...deadline(node.config), "config.channels",
      ];
    case "task":
      return [
        "name", ...people("config.assignees", node.config.assignees), "config.instructions", ...deadline(node.config),
        "config.channels",
      ];
    case "form":
      return [
        "name", "config.form_id",
        ...(node.config.assignee ? person("config.assignee", node.config.assignee) : ["config.assignee"]),
        "config.instructions", ...deadline(node.config), "config.channels",
      ];
    case "wait":
      return [
        "name", "config.event", "config.time",
        ...(node.config.duration ? ["config.duration.amount", "config.duration.unit"] : []),
        ...(node.config.until !== null ? ["config.until"] : []),
      ];
    case "action": {
      const run = tableRunOf(node);
      return ["name", ...(run ? tableStep(run, tables) : ["config.run.action", "config.run"])];
    }
    case "notify":
      return [
        "name", ...people("config.recipients", node.config.recipients), "config.params.title", "config.params.body",
        "config.channels", ...(node.config.template === "system.message" ? [] : ["config.template"]),
      ];
    case "end":
      return ["name", "config.outcome", ...(node.config.outcome === "completed" ? [] : ["config.channels"])];
    case "sub_workflow":
      return ["name", "config.workflow_id", ...Object.keys(node.config.inputs ?? {}).map((name) => `config.inputs.${name}`)];
    default:
      return ["name"];
  }
}

export function closestAnchor(field: string | null, anchors: string[]): string | null {
  if (field === null) return null;
  return anchors.reduce<string | null>(
    (best, a) => ((field === a || field.startsWith(`${a}.`)) && a.length > (best?.length ?? -1) ? a : best),
    null,
  );
}

/** The messages of each anchor, each once, and those that belong to none. */
export function placeIssues(issues: WorkflowIssue[], anchors: string[]) {
  const placed = new Map<string, string[]>();
  const rest: string[] = [];
  for (const issue of issues) {
    const anchor = closestAnchor(issue.field, anchors);
    const list = anchor === null ? rest : (placed.get(anchor) ?? []);
    if (!list.includes(issue.message)) list.push(issue.message);
    if (anchor !== null) placed.set(anchor, list);
  }
  return { placed, rest };
}
