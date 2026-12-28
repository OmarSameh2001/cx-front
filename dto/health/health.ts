// GET /system/health: how the app and what works behind it are doing, over
// every organisation; platform admins only. Counts, times and codes, never an
// organisation, a person or an error's text.

export type CheckStatus = "ok" | "warning" | "down" | "off";
export type CheckGroup = "jobs" | "services" | "channels" | "deployment";
export type JobStatus = "ok" | "late" | "never" | "off" | "unknown";

export interface HealthCheck {
  key: string;
  group: CheckGroup;
  status: CheckStatus;
  // what was found, e.g. "log_only"
  code: string | null;
  data: Record<string, unknown>;
}

export interface HealthJob {
  name: string;
  every_seconds: number;
  last_run_at: string | null;
  status: JobStatus;
}

export interface HealthQueue {
  name: string;
  // due now and not taken yet
  depth: number;
  // how long the oldest has waited; null when the queue is empty
  lag_seconds: number | null;
  status: "ok" | "warning";
}

export interface SystemHealth {
  checked_at: string;
  // the worst of all; "off" doesn't count
  status: "ok" | "warning" | "down";
  runner: "inline" | "celery";
  checks: HealthCheck[];
  jobs: HealthJob[];
  // empty when they couldn't be counted
  queues: HealthQueue[];
  // in the last 24 hours; empty too when they couldn't be counted
  failed_jobs: { name: string; count: number; last_at: string }[];
  // null when they couldn't be counted
  stopped_workflows_24h: number | null;
  // on someone's answer
  waiting_workflows: number | null;
}
