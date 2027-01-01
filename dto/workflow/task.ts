import type { FieldType } from "@/dto/form/form-field";
import type { QuestionConfig } from "@/dto/form/question-config";
import type { Rule } from "@/utils/rules/engine";
import type { ApprovalMode } from "./document";

// revision: a response returned to who sent it, to change and send again.
// form: another form to fill in
export type TaskKind = "approval" | "task" | "revision" | "form";
export type TaskStatus = "pending" | "open" | "done" | "cancelled";
export type TaskOutcome = "approved" | "rejected" | "done" | "resubmitted";

// someone or something by name; the name is null once it is deleted
export interface TaskRef { id: number; name: string | null }

export interface TaskSummary {
  id: number;
  kind: TaskKind;
  status: TaskStatus;
  title: string;
  instance_id: number;
  workflow_name: string;
  form_name: string | null;
  submission_id: number | null;
  // null when the response is anonymous or a customer's
  requester: TaskRef | null;
  // null: anyone with the role in the unit may take it
  assignee: TaskRef | null;
  // true: who it is isn't told, for privacy (assignee is then null)
  assignee_hidden?: boolean;
  // whose task the assignee got by delegation; null also where it isn't told
  on_behalf_of: TaskRef | null;
  // the deadline's clock is stopped: due_at moves when it is resumed
  paused: boolean;
  opened_at: string | null;
  due_at: string | null;
  overdue_at: string | null;
  outcome: TaskOutcome | null;
  decided_at: string | null;
}

/** Why it was routed here. */
export interface TaskWhy {
  // null once the response is anonymised
  rule: "manager" | "unit_head" | "role" | "employee" | "requester" | null;
  of: "requester" | "subject" | null;
  levels: number | null;
  // the managers passed on the way up, the one meant last
  path: TaskRef[];
  role: TaskRef | null;
  unit: TaskRef | null;
  // branch null: no branch's rule held, so it went by "default"
  conditions: { node_id: string; title: string; branch: string | null; when: Rule | null }[];
  // by null: its deadline passed and the workflow gave it to the head of the unit
  reassigned: { from_employee: TaskRef | null; to_employee: TaskRef; by: TaskRef | null; at: string }[];
}

export interface TaskAnswer {
  field_id: number;
  key: string | null;
  question: string;
  type: FieldType;
  options: string[] | null;
  config: QuestionConfig | null;
  // the name a list or branch picker's code stands for
  label: string | null;
  answer: unknown;
}

export interface TaskRequest {
  submission_id: number;
  submitted_at: string | null;
  edited_at: string | null;
  answers: TaskAnswer[];
}

export interface TaskRead extends TaskSummary {
  instructions: string;
  mode: ApprovalMode | null;
  comment_required_on_reject: boolean;
  // a rejection sends the response back to its sender, to change and send again
  returns_on_reject: boolean;
  // what the caller may do with it now
  can_claim: boolean;
  can_decide: boolean;
  can_resubmit: boolean;
  can_reassign: boolean;
  can_pause: boolean;
  can_resume: boolean;
  // kind "form": false once the form was sent, though the task closes a moment later
  can_answer: boolean;
  // the form to fill in; null for the other kinds, and where it would tell of an anonymous response
  form_step: { form_id: number; form_name: string | null } | null;
  // the response being written or sent for it, told only to whose task it is;
  // null again once a timed attempt has expired
  answer_submission_id: number | null;
  comment: string | null;
  why: TaskWhy;
  // null for someone who only looks after the workflows (workflows:read)
  request: TaskRequest | null;
}

export interface TaskHistoryEntry {
  task_id: number;
  kind: TaskKind;
  status: TaskStatus;
  title: string;
  // those of one round were asked together
  round: number;
  assignee: TaskRef | null;
  // true: who it is isn't told, for privacy (assignee is then null)
  assignee_hidden?: boolean;
  decided_by: TaskRef | null;
  on_behalf_of: TaskRef | null;
  paused: boolean;
  outcome: TaskOutcome | null;
  comment: string | null;
  opened_at: string | null;
  due_at: string | null;
  overdue_at: string | null;
  decided_at: string | null;
}

export interface TaskDecision {
  outcome: "approved" | "rejected" | "done";
  comment?: string | null;
  // made up once per decision (a UUID) and sent again when the request is
  // repeated: then nothing happens twice
  decision_key: string;
}

/** The attempt a form task is answered with. */
export interface TaskAnswerStart {
  submission_id: number;
  form_id: number;
}

export interface TaskResubmit {
  answers: Record<string, unknown>;
  decision_key: string;
}
