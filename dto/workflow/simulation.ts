import type { EndOutcome, NodeType, WorkflowDocument } from "./document";

// POST /workflows/{id}/simulate: what a run would do. Nothing is written or sent.

export interface SimulationRequest {
  // the draft on the screen, saved or not
  document?: WorkflowDocument;
  // by question key
  answers: Record<string, unknown>;
  requester_id?: number | null;
  unit_id?: number | null;
  // who the response is about
  subject_id?: number | null;
  score?: number | null;
  // node id -> the way out taken at each visit; the last one repeats
  decisions?: Record<string, string[]>;
}

export type SimulationFlag = "no_approver" | "requester_excluded" | "not_written" | "not_sent" | "lookup_hidden" | "response_assumed";

export interface SimulationStep {
  n: number;
  node_id: string;
  type: NodeType;
  title: string;
  port: string | null;
  status: "done" | "assumed" | "stopped";
  people: { id: number; name: string }[];
  // those the caller may not look up: only counted
  hidden_people: number;
  flags: SimulationFlag[];
  detail: string | null;
}

export interface SimulationResult {
  steps: SimulationStep[];
  outcome: EndOutcome | null;
  stopped: { code: string; message: string } | null;
  score: number | null;
  form: { problems: { field: string; message: string }[] };
}
