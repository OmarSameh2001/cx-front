import type { FieldType } from "@/dto/form/form-field";
import type { QuestionConfig } from "@/dto/form/question-config";
import type { WorkflowDocument } from "./document";

export type WorkflowStatus = "draft" | "live" | "retired";

export interface WorkflowSummary {
  id: number;
  name: string;
  description: string | null;
  status: WorkflowStatus;
  // the version that runs, or ran before it was retired
  version: number | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface WorkflowRead extends WorkflowSummary {
  document: WorkflowDocument;
  // sent back as If-Match to save or publish; an older one is a 409
  draft_etag: string;
  has_unpublished_changes: boolean;
}

export interface WorkflowCreate {
  name: string;
  description?: string | null;
  document?: WorkflowDocument;
}

export interface WorkflowUpdate {
  name?: string;
  description?: string | null;
  document?: WorkflowDocument;
}

export interface WorkflowVersionSummary {
  number: number;
  published_at: string;
  published_by: number | null;
  // null once they are deleted
  published_by_name: string | null;
}

export interface WorkflowVersionRead extends WorkflowVersionSummary {
  document: WorkflowDocument;
}

/** A document to start from, in the reader's language (cx-api/modules/workflows/templates.py). */
export interface WorkflowTemplate {
  key: string;
  name: string;
  description: string;
  document: WorkflowDocument;
  // what is the organisation's own, left null in it. All of it is needed: a
  // unit left null means the requester's own, which no check reports
  choose: { node_id: string; field: string; kind: "form" | "role" | "unit" }[];
}

/** What publishing a form broke in what is live. Dashboards only for who may read them. */
export interface AffectedByForm {
  workflows: { id: number; name: string; issues: WorkflowIssue[] }[];
  dashboards: { id: number; name: string }[];
}

/** Something to fix before publishing, and where. */
export interface WorkflowIssue {
  code: string;
  node_id: string | null;
  edge_id: string | null;
  // a dotted path inside the node, e.g. "config.approvers.0.role_id"
  field: string | null;
  // already in the page's language
  message: string;
}

// The names of what a document refers to by id, keyed by id. One that was
// deleted, or never was the organisation's, is missing.
export interface WorkflowReferences {
  forms: Record<string, string>;
  roles: Record<string, string>;
  units: Record<string, string>;
  employees: Record<string, string>;
  workflows: Record<string, string>;
  // only those the caller may read
  tables: Record<string, string>;
}

/** What another workflow can give this one when it starts it. */
export interface WorkflowInputs {
  workflow_id: number;
  version: number;
  // null: for the responses of any form
  form_id: number | null;
  // it has events of its own, so no other workflow can start it
  starts_by_itself: boolean;
  inputs: string[];
}

// The questions and hidden fields of a form's published version: what a
// workflow's rules may read, and what the check before publishing knows.
export interface WorkflowFormFields {
  form_id: number;
  name: string;
  // in the order they are asked; pictures, texts and other display blocks are left out
  questions: {
    key: string;
    question: string;
    type: FieldType;
    options: string[] | null;
    config: QuestionConfig | null;
  }[];
  hidden_fields: { key: string; label: string | null }[];
}
