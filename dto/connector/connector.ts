// Connections to outside systems such as Odoo (T2.10.20). The credential is
// never returned: `secret_masked` is all there is.
export interface ProviderField {
  name: string;
  kind: "text" | "email" | "number" | "boolean";
  required: boolean;
  default: string | number | boolean | null;
}

export interface ConnectorProvider {
  key: string;
  label: string;
  fields: ProviderField[];
}

export interface ConnectorCounts {
  pending: number;
  sent: number;
  failed: number;
  skipped: number;
}

export interface Connection {
  id: number;
  provider: string;
  name: string;
  url: string;
  config: Record<string, string | number | boolean | null>;
  form_ids: number[] | null;
  enabled: boolean;
  secret_masked: string;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_error: string | null;
  created_at: string;
  counts: ConnectorCounts;
}

export interface ConnectionInput {
  provider: string;
  name: string;
  url: string;
  config: Record<string, string | number | boolean>;
  secret: string;
}

export interface ConnectionUpdate {
  name?: string;
  url?: string;
  config?: Record<string, string | number | boolean>;
  secret?: string;
  enabled?: boolean;
}

export interface ConnectionCheck {
  ok: boolean;
  error: string | null;
  info: { server_version?: string; leads?: boolean };
}

export type LinkStatus = "pending" | "sending" | "sent" | "failed" | "skipped";

export interface ConnectorLink {
  id: number;
  submission_id: number;
  status: LinkStatus;
  attempts: number;
  last_error: string | null;
  external: Record<string, unknown>;
  created_at: string;
  sent_at: string | null;
}
