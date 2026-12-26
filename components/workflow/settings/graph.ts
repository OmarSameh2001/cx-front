import { outputPorts, type WorkflowDocument, type WorkflowNode } from "@/dto/workflow/document";

// What can come before a step, following the edges as the check before
// publishing does (cx-api modules/workflows/checks.py, _followed and _reach).

/** The steps an instance may have passed before it comes to this one. In a
 * loop a step can come before itself. */
export function stepsBefore(document: WorkflowDocument, nodeId: string): Set<string> {
  const nodes = new Map(document.nodes.map((n) => [n.id, n]));
  const back = new Map<string, string[]>();
  for (const edge of document.edges) {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    // an edge left behind by a port that is gone, or into the trigger, is never taken
    if (!source || !target || target.type === "trigger" || !outputPorts(source).includes(edge.port)) continue;
    back.set(target.id, [...(back.get(target.id) ?? []), source.id]);
  }
  const seen = new Set<string>();
  const waiting = [nodeId];
  for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
    for (const before of back.get(at) ?? []) {
      if (seen.has(before)) continue;
      seen.add(before);
      waiting.push(before);
    }
  }
  return seen;
}

/** The trigger's node, or undefined; the check refuses more than one. */
export function triggerOf(document: WorkflowDocument) {
  return document.nodes.find((n): n is Extract<WorkflowNode, { type: "trigger" }> => n.type === "trigger");
}
