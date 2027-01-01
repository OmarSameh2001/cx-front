import type { NodeType, WorkflowDocument, WorkflowEdge, WorkflowNode } from "@/dto/workflow/document";
import { equal } from "@/utils/rules/engine";

// What changed between two versions of a workflow document, worked out in the
// browser. Steps are matched by id; moving one on the canvas is not a change.
// Connections are matched by where they start (step and port) and where they
// end, since a connection drawn again gets a new id.

export interface StepRef {
  id: string;
  type: NodeType;
  // "" when the step has no name: the screen shows its type's name
  name: string;
}

/** A group of settings, named in words on screen (workflows.diff.setting.<key>). */
export type SettingKey =
  | "name"
  | "people"
  | "deadline"
  | "conditions"
  | "channels"
  | "form"
  | "events"
  | "data"
  | "mode"
  | "onReject"
  | "commentRequired"
  | "instructions"
  | "message"
  | "action"
  | "duration"
  | "event"
  | "workflow"
  | "outcome"
  | "other";

export interface StepChange {
  step: StepRef;
  settings: SettingKey[];
}

export interface ConnectionRef {
  source: StepRef;
  // the way out as the document has it: "next", "approved", "rejected", "default" or a branch's id
  port: string;
  // a condition branch's own label, when the port is one
  portLabel: string | null;
  target: StepRef;
}

export interface WorkflowDiff {
  added: StepRef[];
  removed: StepRef[];
  changed: StepChange[];
  connectionsAdded: ConnectionRef[];
  connectionsRemoved: ConnectionRef[];
}

// config key -> the group of settings it belongs to
const SETTING_OF: Record<string, SettingKey> = {
  events: "events",
  form_id: "form",
  filter: "conditions",
  fields: "data",
  branches: "conditions",
  until: "conditions",
  approvers: "people",
  assignees: "people",
  assignee: "people",
  recipients: "people",
  mode: "mode",
  on_reject: "onReject",
  comment_required_on_reject: "commentRequired",
  deadline: "deadline",
  channels: "channels",
  instructions: "instructions",
  template: "message",
  params: "message",
  run: "action",
  duration: "duration",
  event: "event",
  workflow_id: "workflow",
  inputs: "data",
  outcome: "outcome",
};

const EMPTY: WorkflowDocument = { schema: "workflow/1.0", nodes: [], edges: [] };

function ref(node: WorkflowNode): StepRef {
  return { id: node.id, type: node.type, name: node.name.trim() };
}

function settingsChanged(before: WorkflowNode, after: WorkflowNode): SettingKey[] {
  const found = new Set<SettingKey>();
  if (before.name.trim() !== after.name.trim()) found.add("name");
  const a = before.config as unknown as Record<string, unknown>;
  const b = after.config as unknown as Record<string, unknown>;
  if (before.type !== after.type) {
    found.add("other");
  } else {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      // equal() ignores key order, and treats a missing key as null
      if (!equal(a[key], b[key])) found.add(SETTING_OF[key] ?? "other");
    }
  }
  return [...found];
}

function connection(edge: WorkflowEdge, doc: WorkflowDocument, other: WorkflowDocument): ConnectionRef | null {
  // a step that is gone from this side may still be on the other
  const find = (id: string) => doc.nodes.find((n) => n.id === id) ?? other.nodes.find((n) => n.id === id);
  const source = find(edge.source);
  const target = find(edge.target);
  if (!source || !target) return null;
  let portLabel: string | null = null;
  if (source.type === "condition") {
    portLabel = source.config.branches.find((b) => b.id === edge.port)?.label.trim() || null;
  }
  return { source: ref(source), port: edge.port, portLabel, target: ref(target) };
}

const edgeKey = (e: WorkflowEdge) => JSON.stringify([e.source, e.port, e.target]);

/** What `after` changed since `before`; `before` null: nothing came first. */
export function diffDocuments(before: WorkflowDocument | null, after: WorkflowDocument): WorkflowDiff {
  const old = before ?? EMPTY;
  const oldNodes = new Map(old.nodes.map((n) => [n.id, n]));
  const newNodes = new Map(after.nodes.map((n) => [n.id, n]));

  const added = after.nodes.filter((n) => !oldNodes.has(n.id)).map(ref);
  const removed = old.nodes.filter((n) => !newNodes.has(n.id)).map(ref);
  const changed: StepChange[] = [];
  for (const node of after.nodes) {
    const was = oldNodes.get(node.id);
    if (!was) continue;
    const settings = settingsChanged(was, node);
    if (settings.length > 0) changed.push({ step: ref(node), settings });
  }

  const oldEdges = new Set(old.edges.map(edgeKey));
  const newEdges = new Set(after.edges.map(edgeKey));
  const connectionsAdded: ConnectionRef[] = [];
  const connectionsRemoved: ConnectionRef[] = [];
  for (const edge of after.edges) {
    if (oldEdges.has(edgeKey(edge))) continue;
    const found = connection(edge, after, old);
    if (found) connectionsAdded.push(found);
  }
  for (const edge of old.edges) {
    if (newEdges.has(edgeKey(edge))) continue;
    const found = connection(edge, old, after);
    if (found) connectionsRemoved.push(found);
  }
  return { added, removed, changed, connectionsAdded, connectionsRemoved };
}

export function isEmptyDiff(d: WorkflowDiff): boolean {
  return (
    d.added.length === 0 &&
    d.removed.length === 0 &&
    d.changed.length === 0 &&
    d.connectionsAdded.length === 0 &&
    d.connectionsRemoved.length === 0
  );
}
