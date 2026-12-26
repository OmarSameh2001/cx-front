// How the background worker is doing, over every organisation; platform
// admins only. Counts and times, never what is in the queues.

export interface QueueHealth {
  name: "events" | "workflow_steps" | "deadlines" | "deliveries";
  // due now and not taken yet
  depth: number;
  // how long the oldest of them has waited; null when the queue is empty
  lag_seconds: number | null;
}

export interface WorkerHealth {
  ok: boolean;
  runner: "inline" | "celery";
  checked_at: string;
  // when the deadline job last finished without an error; null: not known to have run
  deadlines_last_run_at: string | null;
  // it is late after this long
  deadlines_alert_after_seconds: number;
  queues: QueueHealth[];
  // background jobs given up on in the last 24 hours
  failed_jobs_24h: number;
}
