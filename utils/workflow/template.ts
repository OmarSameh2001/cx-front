import type { WorkflowDocument } from "@/dto/workflow/document";
import type { WorkflowTemplate } from "@/dto/workflow/workflow";

export type Choice = WorkflowTemplate["choose"][number];
/** What was chosen, by choiceKey. */
export type Picked = Record<string, { id: number; name: string }>;

export const choiceKey = (c: Choice) => `${c.node_id}/${c.field}`;

/** The template's document with each choice written where it belongs. */
export function fillTemplate(template: Pick<WorkflowTemplate, "document" | "choose">, picked: Picked): WorkflowDocument {
  const document = structuredClone(template.document);
  for (const choice of template.choose) {
    const value = picked[choiceKey(choice)];
    // a dotted path inside the node: "config.approvers.0.role_id"
    const path = choice.field.split(".");
    const last = path.pop()!;
    let at: unknown = document.nodes.find((n) => n.id === choice.node_id);
    for (const part of path) at = (at as Record<string, unknown> | undefined)?.[part];
    // never left out in silence: a blank unit means the requester's own
    if (!value || !at || typeof at !== "object") throw new Error(`template: nothing filled in for ${choiceKey(choice)}`);
    (at as Record<string, unknown>)[last] = value.id;
  }
  return document;
}
