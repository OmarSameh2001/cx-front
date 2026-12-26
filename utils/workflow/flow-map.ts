import type { Edge, Node } from "@xyflow/react";

import { outputPorts, type WorkflowDocument, type WorkflowEdge, type WorkflowNode } from "@/dto/workflow/document";
import type { WorkflowIssue } from "@/dto/workflow/workflow";
import type { Point } from "./document-edit";

// From the document to what React Flow draws. The document is the only thing
// that is edited; these are worked out from it on each change. A step that
// didn't change keeps its object, so React Flow doesn't draw it again.

export type StepFlowNode = Node<{ step: WorkflowNode; title: string; issues: number }, "step">;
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
}

export interface FlowTexts {
  title: (node: WorkflowNode) => string;
  nodeLabel: (node: WorkflowNode, issues: number) => string;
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
    const ariaLabel = texts.nodeLabel(step, issues);
    return kept(madeNodes, step, [issues, selected, measured, position, title, ariaLabel, texts.nodeRole], () => ({
      id: step.id,
      type: "step" as const,
      position,
      data: { step, title, issues },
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
    const lane = source ? Math.max(0, outputPorts(source).indexOf(edge.port)) : 0;
    const ariaLabel = texts.edgeLabel(edge, issues);
    return kept(madeEdges, edge, [issues, selected, lane, ariaLabel, texts.edgeRole], () => ({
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
