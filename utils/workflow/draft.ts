import type { WorkflowDocument, WorkflowNode } from "@/dto/workflow/document";
import type { WorkflowRead } from "@/dto/workflow/workflow";

// What the canvas edits, saves and undoes (T3.7.2). It is kept in memory
// only: never in the browser's storage, the URL or the console.
export interface WorkflowDraft {
  name: string;
  description: string;
  document: WorkflowDocument;
}

// the API's limits (cx-api/modules/workflows/dto.py)
export const NAME_MAX = 120;
export const DESCRIPTION_MAX = 2000;
const FAR = 1_000_000;

export const draftOf = (saved: WorkflowRead): WorkflowDraft => ({
  name: saved.name,
  description: saved.description ?? "",
  document: saved.document,
});

const rounded = (value: number): number => Math.max(-FAR, Math.min(FAR, Math.round(value)));

/** A step as the API stores it: its Labels (modules/schemas/fields.py) lose the spaces around them. */
function stored(node: WorkflowNode): WorkflowNode {
  const same = { ...node, name: node.name.trim(), position: { x: rounded(node.position.x), y: rounded(node.position.y) } };
  if (same.type !== "condition") return same;
  return { ...same, config: { ...same.config, branches: same.config.branches.map((b) => ({ ...b, label: b.label.trim() })) } };
}

/** What a save sends, as the API will store it. The page itself keeps what was
 * typed and the positions as they are. */
export function payloadOf(draft: WorkflowDraft) {
  return {
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    document: { ...draft.document, nodes: draft.document.nodes.map(stored) },
  };
}
export type DraftPayload = ReturnType<typeof payloadOf>;

/** Two drafts save the same when this is the same. */
export const draftKey = (draft: WorkflowDraft): string => JSON.stringify(payloadOf(draft));

// the API may send the keys of an object back in another order
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, sorted(v)])
  );
}

type Saved = Pick<DraftPayload, "name" | "description"> & { document: WorkflowDocument };

/** The same for two saved drafts that hold the same, whatever the order of their keys. */
export const storedKey = ({ name, description, document }: Saved): string =>
  JSON.stringify(sorted({ name, description, document }));

export const sameDraft = (a: Saved, b: Saved): boolean => storedKey(a) === storedKey(b);
