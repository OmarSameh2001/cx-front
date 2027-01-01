export type Severity = "debug" | "info" | "notice" | "warning" | "error" | "critical";

export const SEVERITIES: Severity[] = ["debug", "info", "notice", "warning", "error", "critical"];

// One changed field. "value": old -> new; "set": items added and removed;
// "hidden": personal data, changed but never shown.
export interface AuditChange {
  field: string;
  kind: "value" | "set" | "hidden";
  old: unknown;
  new: unknown;
  added: unknown[];
  removed: unknown[];
}

export interface AuditEvent {
  id: number;
  occurred_at: string;
  organisation_id: number | null;
  severity: Severity;
  action: string;
  action_label: string;
  entity_type: string | null;
  entity_id: number | null;
  actor_id: number | null;
  ip: string | null;
  correlation_id: string | null;
  changes: AuditChange[];
  data: Record<string, unknown> | null;
  // some values are kept from this reader
  masked?: boolean;
}

export interface AuditPage {
  items: AuditEvent[];
  next_cursor: string | null;
  // current names of the records on the page: names.employee["3"] = "Sara Ali"
  names: Record<string, Record<string, string>>;
}

export interface AuditQuery {
  min_severity?: Severity;
  action_prefix?: string;
  actions?: string[];
  entity_type?: string;
  entity_id?: number;
  actor_id?: number;
  workflow_id?: number;
  correlation_id?: string;
  occurred_from?: string;
  occurred_to?: string;
  cursor?: string;
  limit?: number;
}

export interface AuditCatalogue {
  severities: { name: Severity; level: number }[];
  actions: { name: string; label: string; severity: Severity }[];
  entity_types: { name: string }[];
}
