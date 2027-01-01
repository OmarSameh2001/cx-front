import type { Edge, Node } from "@xyflow/react";

import { outputPorts, type WorkflowDocument, type WorkflowEdge, type WorkflowNode } from "@/dto/workflow/document";
import type { WorkflowIssue } from "@/dto/workflow/workflow";
import type { Point } from "./document-edit";

// From the document to what React Flow draws. The document is the only thing
// that is edited; these are worked out from it on each change. A step that
// didn't change keeps its object, so React Flow doesn't draw it again.

/** A way a run took, or would take, drawn over the workflow. */
export interface PathView {
  // node id -> the numbers of its visits
  visits: ReadonlyMap<string, number[]>;
  edges: ReadonlySet<string>;
  // where it stands, or stops
  here: { node: string; state: "waiting" | "running" | "failed" | "stopped" } | null;
}
export type NodeMark = { numbers: string; state: "waiting" | "running" | "failed" | "stopped" | null };

export type StepFlowNode = Node<{
  step: WorkflowNode; title: string; issues: number;
  // with a path shown: what this step has of it, or that it isn't on it
  mark?: NodeMark | "off";
  // where the step's settings aren't known: its ways out, from the edges
  ports?: string[];
}, "step">;
export type StepFlowEdge = Edge<{ passes: number | null; issues: number; lane: number }, "step">;

export interface Size {
  width: number;
  height: number;
}

/** What is on the screen and not in the document. */
export interface CanvasView {
  selectedNodes: ReadonlySet<string>;
  selectedEdges: ReadonlySet<string>;
  sizes: ReadonlyMap<string, Size>;
  // steps being dragged: the document takes their place when they are let go
  dragged: ReadonlyMap<string, Point>;
  nodeIssues: Readonly<Record<string, number>>;
  edgeIssues: Readonly<Record<string, number>>;
  path?: PathView;
  // node id -> ways out, for a document without settings
  ports?: ReadonlyMap<string, string[]>;
}

export function pathOf(
  document: WorkflowDocument, visits: { n: number; node_id: string; port: string | null }[], here: PathView["here"],
): PathView {
  const numbers = new Map<string, number[]>();
  const taken = new Set<string>();
  for (const v of visits) {
    numbers.set(v.node_id, [...(numbers.get(v.node_id) ?? []), v.n]);
    const edge = document.edges.find((e) => e.source === v.node_id && e.port === v.port);
    if (edge) taken.add(edge.id);
  }
  // a run's listed steps leave out the trigger it began at: on the way, unnumbered
  const start = document.nodes.find((n) => n.type === "trigger");
  if (start && visits.length > 0 && !numbers.has(start.id)) {
    numbers.set(start.id, []);
    const edge = document.edges.find((e) => e.source === start.id && e.port === "next");
    if (edge) taken.add(edge.id);
  }
  return { visits: numbers, edges: taken, here };
}

export interface FlowTexts {
  title: (node: WorkflowNode) => string;
  nodeLabel: (node: WorkflowNode, issues: number) => string;
  // added to the label of a step when a path is shown
  markLabel: (mark: NodeMark | "off") => string;
  edgeLabel: (edge: WorkflowEdge, issues: number) => string;
  // what a screen reader calls a step and a connection
  nodeRole: string;
  edgeRole: string;
}

/** `made` again when it was made of the same things, or else a new one. */
function kept<K extends object, V>(cache: WeakMap<K, { of: unknown[]; made: V }>, key: K, of: unknown[], make: () => V): V {
  const last = cache.get(key);
  if (last && last.of.length === of.length && last.of.every((v, i) => Object.is(v, of[i]))) return last.made;
  const made = make();
  cache.set(key, { of, made });
  return made;
}

// by the part of the document itself: once that is let go, so is what is here
const madeNodes = new WeakMap<WorkflowNode, { of: unknown[]; made: StepFlowNode }>();
const madeEdges = new WeakMap<WorkflowEdge, { of: unknown[]; made: StepFlowEdge }>();

export function toFlowNodes(document: WorkflowDocument, view: CanvasView, texts: FlowTexts): StepFlowNode[] {
  return document.nodes.map((step) => {
    const issues = view.nodeIssues[step.id] ?? 0;
    const selected = view.selectedNodes.has(step.id);
    const measured = view.sizes.get(step.id);
    const position = view.dragged.get(step.id) ?? step.position;
    const title = texts.title(step);
    const visits = view.path?.visits.get(step.id);
    const here = view.path?.here?.node === step.id ? view.path.here.state : null;
    const mark: NodeMark | "off" | undefined =
      view.path && (visits || here ? { numbers: visits?.join(", ") ?? "", state: here } : "off");
    const ariaLabel = [texts.nodeLabel(step, issues), mark ? texts.markLabel(mark) : ""].filter(Boolean).join(" ");
    const ports = view.ports && (view.ports.get(step.id) ?? []);
    // the aria label says the mark, so it stands for it here
    return kept(madeNodes, step, [issues, selected, measured, position, title, ariaLabel, texts.nodeRole, ports?.join(" ")], () => ({
      id: step.id,
      type: "step" as const,
      position,
      data: { step, title, issues, ...(mark && { mark }), ...(ports && { ports }) },
      selected,
      ariaLabel,
      domAttributes: { "aria-roledescription": texts.nodeRole },
      ...(measured && { measured }),
    }));
  });
}

export function toFlowEdges(document: WorkflowDocument, view: CanvasView, texts: FlowTexts): StepFlowEdge[] {
  const nodes = new Map(document.nodes.map((n) => [n.id, n]));
  return document.edges.map((edge) => {
    const issues = view.edgeIssues[edge.id] ?? 0;
    const selected = view.selectedEdges.has(edge.id);
    const source = nodes.get(edge.source);
    // ways back from the same step run beside each other, not on top
    const ports = source && (view.ports ? (view.ports.get(source.id) ?? []) : outputPorts(source));
    const lane = ports ? Math.max(0, ports.indexOf(edge.port)) : 0;
    const className = view.path ? (view.path.edges.has(edge.id) ? "on-path" : "off-path") : "";
    const ariaLabel = texts.edgeLabel(edge, issues);
    return kept(madeEdges, edge, [issues, selected, lane, ariaLabel, texts.edgeRole, className], () => ({
      className,
      id: edge.id,
      type: "step" as const,
      source: edge.source,
      sourceHandle: edge.port,
      target: edge.target,
      data: { passes: edge.max_passes, issues, lane },
      selected,
      ariaLabel,
      domAttributes: { "aria-roledescription": texts.edgeRole },
      markerEnd: { type: "arrowclosed" as const, width: 18, height: 18 },
    }));
  });
}

/** How many issues each step, or each edge, has. An edge's own aren't counted on its step. */
export function countIssues(issues: WorkflowIssue[]) {
  const nodes: Record<string, number> = {};
  const edges: Record<string, number> = {};
  for (const issue of issues) {
    if (issue.edge_id) edges[issue.edge_id] = (edges[issue.edge_id] ?? 0) + 1;
    else if (issue.node_id) nodes[issue.node_id] = (nodes[issue.node_id] ?? 0) + 1;
  }
  return { nodes, edges };
}
