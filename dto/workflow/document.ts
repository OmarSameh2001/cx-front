import type { Rule } from "@/utils/rules/engine";

// The workflow document, `workflow/1.x`, as cx-api/modules/workflows/document.py
// defines it. A draft may be unfinished: a field that is null here only stops
// the workflow from being published, not from being saved.

export type TriggerEvent = "submission.submitted" | "submission.late" | "submission.graded";
export type Channel = "in_app" | "email" | "sms" | "whatsapp" | "slack" | "teams";

export const TRIGGER_EVENTS: TriggerEvent[] = ["submission.submitted", "submission.late", "submission.graded"];
export const CHANNELS: Channel[] = ["in_app", "email", "sms", "whatsapp", "slack", "teams"];

// name -> the rule that gives its value; a name is a letter, then letters,
// digits and _ (40 at most)
export type RuleFields = Record<string, Rule>;

// ── people ─────────────────────────────────────────────────────────────────

// whose manager or unit: who sent the response, or who it is about
export type About = "requester" | "subject";

export interface ManagerRule { kind: "manager"; of: About; levels: number }
// without unit_id: the unit of the person `of` names
export interface UnitHeadRule { kind: "unit_head"; of: About; unit_id: number | null }
export interface RoleRule { kind: "role"; of: About; role_id: number | null; unit_id: number | null }
export interface EmployeeRule { kind: "employee"; employee_id: number | null }
// never an approver: nobody approves their own request
export interface RequesterRule { kind: "requester" }

export type ApproverRule = ManagerRule | UnitHeadRule | RoleRule | EmployeeRule;
export type PersonRule = ApproverRule | RequesterRule;
export const MAX_PEOPLE = 10;

// ── deadlines ──────────────────────────────────────────────────────────────

export type TimeUnit = "minutes" | "hours" | "days";

export interface EscalateNotify { kind: "notify"; recipients: PersonRule[] }
export interface EscalateReassign { kind: "reassign"; to: UnitHeadRule }

export interface Deadline {
  amount: number; // 1 to 10,000
  unit: TimeUnit;
  // business: only the organisation's working hours count
  clock: "business" | "calendar";
  remind_at_percent: number | null; // 1 to 99; null: no reminder
  // null: those asked are told it is overdue
  escalation: EscalateNotify | EscalateReassign | null;
}

// ── what each node type is set to ──────────────────────────────────────────

export interface TriggerConfig {
  // none: only another workflow starts it
  events: TriggerEvent[];
  form_id: number | null;
  filter: Rule | null;
  fields: RuleFields;
}
export interface Branch { id: string; label: string; when: Rule | null }
export interface ConditionConfig { branches: Branch[] }
export type ApprovalMode = "any" | "all" | "majority" | "sequential";
export interface ApprovalConfig {
  approvers: ApproverRule[];
  mode: ApprovalMode;
  // route: leaves by "rejected"; return: back to who sent it, with no "rejected" port
  on_reject: "route" | "return";
  comment_required_on_reject: boolean;
  deadline: Deadline | null;
  channels: Channel[];
}
export interface TaskConfig {
  assignees: PersonRule[];
  instructions: string;
  deadline: Deadline | null;
  channels: Channel[];
}
export interface FormConfig {
  form_id: number | null;
  assignee: PersonRule | null;
  instructions: string;
  deadline: Deadline | null;
  channels: Channel[];
}
export type ReviewStatus = "in_review" | "approved" | "rejected";
// which row of a table: the one whose `column` holds the value; "id" is the row's own
export interface RowMatch { column: string | null; value: Rule | null }
// what goes into each column, by its key: "" empties one, null isn't chosen yet
export type RowValues = Record<string, Rule>;
export type TableAction =
  | { action: "table.insert_row"; table_id: number | null; values: RowValues }
  | { action: "table.update_row" | "table.upsert_row"; table_id: number | null; match: RowMatch; values: RowValues }
  | { action: "table.find_row"; table_id: number | null; match: RowMatch };
export const ACTIONS = [
  "submission.set_review_status", "table.insert_row", "table.update_row", "table.upsert_row", "table.find_row",
] as const;
export type ActionName = (typeof ACTIONS)[number];
export interface ActionConfig {
  run: { action: "submission.set_review_status"; status: ReviewStatus | null } | TableAction | null;
}
export interface NotifyConfig {
  recipients: PersonRule[];
  // "system.message" is the only one allowed: free text, params title and body
  template: string | null;
  params: RuleFields;
  channels: Channel[];
}
// what a wait step can wait for, besides a time: that the response is graded,
// or that its review came to approved or rejected
export type WaitEvent = "submission.graded" | "submission.reviewed";
export interface WaitConfig {
  // a time: one of the two at most. With an event it is the longest wait
  duration: { amount: number; unit: TimeUnit } | null;
  until: Rule | null;
  event: WaitEvent | null;
}
export interface SubWorkflowConfig { workflow_id: number | null; inputs: RuleFields }
export type EndOutcome = "completed" | "approved" | "rejected";
export interface EndConfig { outcome: EndOutcome; channels: Channel[] }

export interface NodeConfigs {
  trigger: TriggerConfig;
  condition: ConditionConfig;
  approval: ApprovalConfig;
  task: TaskConfig;
  form: FormConfig;
  action: ActionConfig;
  notify: NotifyConfig;
  wait: WaitConfig;
  sub_workflow: SubWorkflowConfig;
  end: EndConfig;
}
export type NodeType = keyof NodeConfigs;

// ── nodes and edges ────────────────────────────────────────────────────────

// ids: letters, digits, _ and -, 40 at most
export type NodeOf<T extends NodeType> = {
  id: string;
  type: T;
  name: string;
  position: { x: number; y: number };
  config: NodeConfigs[T];
};
export type WorkflowNode = { [T in NodeType]: NodeOf<T> }[NodeType];

export interface WorkflowEdge {
  id: string;
  source: string;
  port: string;
  target: string;
  // on an edge that leads back: how often it may be taken, 1 to 20
  max_passes: number | null;
}

export interface WorkflowDocument {
  schema: "workflow/1.0";
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export const MAX_NODES = 200;
export const MAX_EDGES = 500;
export const MAX_BRANCHES = 20;

// The types the canvas offers.
export const PALETTE: NodeType[] = [
  "trigger", "condition", "approval", "task", "form", "action", "notify", "wait", "sub_workflow", "end",
];

/** The settings of a step that reads or writes a data table; null for any other. */
export function tableRunOf(node: WorkflowNode): TableAction | null {
  const run = node.type === "action" ? node.config.run : null;
  return run && run.action !== "submission.set_review_status" ? run : null;
}

/** The ways out of a node, each needing one edge (document.py, output_ports). */
export function outputPorts(node: WorkflowNode): string[] {
  switch (node.type) {
    case "end":
      return [];
    case "condition":
      return [...node.config.branches.map((b) => b.id), "default"];
    case "approval":
      return node.config.on_reject === "return" ? ["approved"] : ["approved", "rejected"];
    case "wait":
      // for an event, but not longer than a time: either may come first
      return node.config.event && (node.config.duration || node.config.until !== null) ? ["next", "timeout"] : ["next"];
    default:
      return ["next"];
  }
}

/** What a node just dropped on the canvas is set to: the API's own defaults. */
export function defaultConfig<T extends NodeType>(type: T): NodeConfigs[T] {
  const defaults: { [K in NodeType]: () => NodeConfigs[K] } = {
    trigger: () => ({ events: ["submission.submitted"], form_id: null, filter: null, fields: {} }),
    condition: () => ({ branches: [] }),
    approval: () => ({
      approvers: [], mode: "any", on_reject: "route", comment_required_on_reject: false, deadline: null,
      channels: ["in_app", "email"],
    }),
    task: () => ({ assignees: [], instructions: "", deadline: null, channels: ["in_app", "email"] }),
    form: () => ({
      form_id: null, assignee: null, instructions: "", deadline: null, channels: ["in_app", "email"],
    }),
    action: () => ({ run: null }),
    notify: () => ({ recipients: [], template: "system.message", params: {}, channels: ["in_app"] }),
    wait: () => ({ duration: null, until: null, event: null }),
    sub_workflow: () => ({ workflow_id: null, inputs: {} }),
    end: () => ({ outcome: "completed", channels: ["in_app", "email"] }),
  };
  return defaults[type]();
}

/** An id for a new node, edge or branch. */
export function newPartId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}
