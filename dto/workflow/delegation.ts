import type { TaskRef } from "./task";

export type DelegationStatus = "scheduled" | "active" | "ended";

export interface Delegation {
  id: number;
  // whose tasks, and who gets them
  employee: TaskRef;
  delegate: TaskRef;
  starts_at: string;
  ends_at: string;
  // set when ended early
  ended_at: string | null;
  status: DelegationStatus;
  // null: every workflow
  workflows: TaskRef[] | null;
  created_by: TaskRef | null;
  can_end: boolean;
}

export interface DelegationCreate {
  // left out: the caller. Somebody else needs an admin
  employee_id?: number;
  delegate_id: number;
  // ISO with an offset; null: now
  starts_at: string | null;
  ends_at: string;
  // null: every workflow
  workflow_ids: number[] | null;
}
