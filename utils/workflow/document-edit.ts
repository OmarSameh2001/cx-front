import {
  defaultConfig,
  MAX_EDGES,
  MAX_NODES,
  newPartId,
  outputPorts,
  type NodeType,
  type WorkflowDocument,
  type WorkflowEdge,
  type WorkflowNode,
} from "@/dto/workflow/document";

// What the canvas does to a workflow document (T3.7.2). Each function returns
// a new document, or the one it was given when there is nothing to change.

export interface Point {
  x: number;
  y: number;
}
export interface Connection {
  source: string;
  port: string;
  target: string;
}

// the size of a step before the browser has measured it
export const NODE_WIDTH = 240;
export const NODE_HEIGHT = 110;
export const PORT_WIDTH = 112;

/** Each port needs room for its label, so a step with many is wider. */
export const nodeWidth = (node: WorkflowNode): number =>
  Math.max(NODE_WIDTH, outputPorts(node).length * PORT_WIDTH);

export const emptyDocument = (): WorkflowDocument => ({ schema: "workflow/1.0", nodes: [], edges: [] });

export const hasTrigger = (document: WorkflowDocument): boolean => document.nodes.some((n) => n.type === "trigger");

// ── steps ──────────────────────────────────────────────────────────────────

export type AddRefusal = "nodesFull" | "secondTrigger";

export function whyNotAdd(document: WorkflowDocument, type: NodeType): AddRefusal | null {
  if (document.nodes.length >= MAX_NODES) return "nodesFull";
  if (type === "trigger" && hasTrigger(document)) return "secondTrigger";
  return null;
}

export function addNode(
  document: WorkflowDocument, type: NodeType, position: Point, id: string = newPartId("node")
): WorkflowDocument {
  if (whyNotAdd(document, type) !== null) return document;
  const node = { id, type, name: "", position, config: defaultConfig(type) } as WorkflowNode;
  return { ...document, nodes: [...document.nodes, node] };
}

/** Puts a changed step back. Edges on ports it no longer has go with it. */
export function updateNode(document: WorkflowDocument, node: WorkflowNode): WorkflowDocument {
  if (!document.nodes.some((n) => n.id === node.id)) return document;
  const ports = outputPorts(node);
  const edges = document.edges.filter((e) => e.source !== node.id || ports.includes(e.port));
  return {
    ...document,
    nodes: document.nodes.map((n) => (n.id === node.id ? node : n)),
    edges: edges.length === document.edges.length ? document.edges : edges,
  };
}

export function moveNodes(document: WorkflowDocument, positions: ReadonlyMap<string, Point>): WorkflowDocument {
  let moved = false;
  const nodes = document.nodes.map((n) => {
    const to = positions.get(n.id);
    if (!to || (to.x === n.position.x && to.y === n.position.y)) return n;
    moved = true;
    return { ...n, position: { x: to.x, y: to.y } };
  });
  return moved ? { ...document, nodes } : document;
}

/** Without these steps and edges, nor the edges that touched the steps. */
export function removeParts(
  document: WorkflowDocument, nodeIds: Iterable<string>, edgeIds: Iterable<string> = []
): WorkflowDocument {
  const gone = new Set(nodeIds);
  const cut = new Set(edgeIds);
  const nodes = document.nodes.filter((n) => !gone.has(n.id));
  const edges = document.edges.filter((e) => !cut.has(e.id) && !gone.has(e.source) && !gone.has(e.target));
  if (nodes.length === document.nodes.length && edges.length === document.edges.length) return document;
  return { ...document, nodes, edges };
}

/**
 * Where to put a new step so that it covers no other: `wanted` is the middle
 * of what is in view. The nearest free place around it, or a little further
 * down each time when there is none.
 */
export function freePosition(
  document: WorkflowDocument, wanted: Point, sizes: ReadonlyMap<string, { width: number; height: number }> = new Map()
): Point {
  const free = (at: Point) =>
    document.nodes.every((n) => {
      const width = sizes.get(n.id)?.width ?? nodeWidth(n);
      const height = sizes.get(n.id)?.height ?? NODE_HEIGHT;
      return (
        at.x + NODE_WIDTH + 24 <= n.position.x || n.position.x + width + 24 <= at.x ||
        at.y + NODE_HEIGHT + 24 <= n.position.y || n.position.y + height + 24 <= at.y
      );
    });
  const start = { x: Math.round(wanted.x - NODE_WIDTH / 2), y: Math.round(wanted.y - NODE_HEIGHT / 2) };
  // below first, as a workflow is read from the top down
  for (const dx of [0, 1, -1]) {
    for (const dy of [0, 1, 2, -1, -2]) {
      const at = { x: start.x + dx * (NODE_WIDTH + 40), y: start.y + dy * (NODE_HEIGHT + 60) };
      if (free(at)) return at;
    }
  }
  const lowest = Math.max(...document.nodes.map((n) => n.position.y + (sizes.get(n.id)?.height ?? NODE_HEIGHT)));
  return { x: start.x, y: Math.round(lowest + 60) };
}

// ── edges ──────────────────────────────────────────────────────────────────

/**
 * Whether an edge from `source` to `target` would close a loop that nothing
 * limits: a way back to `source` over edges without max_passes. A loop that
 * already has a limited edge is limited as it is (checks.py, unbounded_loop).
 * The edge now on that port is left out, as the new one replaces it.
 */
export function closesLoop(document: WorkflowDocument, { source, port, target }: Connection): boolean {
  if (source === target) return true;
  const forward = new Map<string, string[]>();
  for (const e of document.edges) {
    if (e.max_passes !== null || (e.source === source && e.port === port)) continue;
    forward.set(e.source, [...(forward.get(e.source) ?? []), e.target]);
  }
  const seen = new Set([target]);
  const waiting = [target];
  while (waiting.length > 0) {
    for (const next of forward.get(waiting.pop()!) ?? []) {
      if (next === source) return true;
      if (!seen.has(next)) {
        seen.add(next);
        waiting.push(next);
      }
    }
  }
  return false;
}

export type ConnectRefusal = "missing" | "intoTrigger" | "edgesFull";

export function whyNotConnect(document: WorkflowDocument, { source, port, target }: Connection): ConnectRefusal | null {
  const from = document.nodes.find((n) => n.id === source);
  const to = document.nodes.find((n) => n.id === target);
  if (!from || !to || !outputPorts(from).includes(port)) return "missing";
  if (to.type === "trigger") return "intoTrigger";
  const replaces = document.edges.some((e) => e.source === source && e.port === port);
  return !replaces && document.edges.length >= MAX_EDGES ? "edgesFull" : null;
}

/** One edge per port: a new one takes the place of the one that was there. */
export function connect(
  document: WorkflowDocument, connection: Connection, id: string = newPartId("edge")
): WorkflowDocument {
  if (whyNotConnect(document, connection) !== null) return document;
  const { source, port, target } = connection;
  const there = document.edges.filter((e) => e.source === source && e.port === port);
  if (there.length === 1 && there[0].target === target) return document;
  const edge: WorkflowEdge = { id, source, port, target, max_passes: closesLoop(document, connection) ? 1 : null };
  return { ...document, edges: [...document.edges.filter((e) => !there.includes(e)), edge] };
}

export function disconnect(document: WorkflowDocument, source: string, port: string): WorkflowDocument {
  return removeParts(document, [], document.edges.filter((e) => e.source === source && e.port === port).map((e) => e.id));
}

export function setMaxPasses(document: WorkflowDocument, edgeId: string, maxPasses: number | null): WorkflowDocument {
  const edge = document.edges.find((e) => e.id === edgeId);
  if (!edge || edge.max_passes === maxPasses) return document;
  return {
    ...document,
    edges: document.edges.map((e) => (e.id === edgeId ? { ...e, max_passes: maxPasses } : e)),
  };
}

// ── names ──────────────────────────────────────────────────────────────────

/** What to call each step: its name, or its type, numbered when several of a type have none. */
export function stepNames(document: Pick<WorkflowDocument, "nodes">, typeName: (type: NodeType) => string): Record<string, string> {
  const unnamed = new Map<NodeType, number>();
  for (const n of document.nodes) if (!n.name.trim()) unnamed.set(n.type, (unnamed.get(n.type) ?? 0) + 1);
  const counted = new Map<NodeType, number>();
  return Object.fromEntries(
    document.nodes.map((n) => {
      if (n.name.trim()) return [n.id, n.name.trim()];
      const number = (counted.get(n.type) ?? 0) + 1;
      counted.set(n.type, number);
      return [n.id, unnamed.get(n.type)! > 1 ? `${typeName(n.type)} ${number}` : typeName(n.type)];
    })
  );
}
