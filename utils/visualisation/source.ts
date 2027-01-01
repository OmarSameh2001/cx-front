import type { FormSource, Source } from "@/dto/visualisation/dashboard";

// The sources of charts (E4.6). "table:4" names one in a list or a select.

const IDS = {
  form: "form_id", workflow: "workflow_id", workflow_tasks: "workflow_id", table: "table_id", dataset: "dataset_id",
} as const;

// those every form has, and a workflow's places: their names are texts of this app
export const SHARED_FIELDS = ["submitted_at", "unit", "branch", "employee", "status", "score", "decision_hours"] as const;

export const isShared = (field: string): boolean => (SHARED_FIELDS as readonly string[]).includes(field);

export const idOf = (source: Source): number => (source as unknown as Record<string, number>)[IDS[source.type]];

export const keyOf = (source: Source): string => `${source.type}:${idOf(source)}`;

export function sourceFrom(key: string): Source {
  const [type, id] = key.split(":") as [Source["type"], string];
  return { type, [IDS[type]]: Number(id) } as unknown as Source;
}

/** The source these fields are of. */
export const sourceOf = (source: FormSource): Source => source.source ?? { type: "form", form_id: source.form_id ?? 0 };

/** The field that answers "which units, branches or people" in this source; null: it has none. */
export function placeField(source: Source, dimension: "unit" | "branch" | "employee"): string | null {
  if (source.type === "form") return dimension;
  if (source.type === "workflow") return dimension === "employee" ? null : dimension;
  if (source.type === "workflow_tasks") return dimension === "employee" ? "assignee" : dimension;
  return null;
}
