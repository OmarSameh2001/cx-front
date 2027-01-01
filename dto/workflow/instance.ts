import type { EndOutcome, NodeType } from "./document";

// cancelled: somebody stopped it
export type RunStatus = "running" | "waiting" | "completed" | "failed" | "cancelled";
export const RUN_STATUSES: RunStatus[] = ["running", "waiting", "completed", "failed", "cancelled"];

/** One run of a workflow for one response. No names: who is asked is on the task pages. */
export interface WorkflowRun {
  id: number;
  workflow_id: number;
  workflow_name: string;
  version: number;
  status: RunStatus;
  // how it ended; null until it has
  outcome: EndOutcome | null;
  form_name: string | null;
  submission_id: number | null;
  // the step it stands at, or ended at; the title is "" for one without a name.
  // All empty where the step would tell of an anonymous response
  step: { node_id: string; title: string; type: NodeType | null };
  // why it stopped: a code, and in the page's language
  error: string | null;
  error_message: string | null;
  // the run that started it, when another workflow did
  parent_id: number | null;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  // when it goes on by itself; null also where that would tell of an anonymous response
  wake_at: string | null;
}

/** Why a run needs somebody: it stopped on an error, its next step is late, or
 * nobody who was asked is there to do it. */
/** The way a run took (GET /workflow-instances/{id}/path): the drawing without its settings. */
export interface RunPath {
  id: number;
  workflow_id: number;
  workflow_name: string;
  version: number;
  status: RunStatus;
  document: {
    nodes: { id: string; type: NodeType; name: string; position: { x: number; y: number } }[];
    edges: { id: string; source: string; port: string; target: string }[];
  };
  visited: { n: number; node_id: string; port: string | null; at: string | null }[];
  current_node_id: string | null;
  error_node_id: string | null;
  // the way would tell of an anonymous response, or of a table the person can't read
  hidden: boolean;
}

export type StuckReason = "failed" | "late" | "nobody";
export interface StuckRun extends WorkflowRun { reason: StuckReason }
