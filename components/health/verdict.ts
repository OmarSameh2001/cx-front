import type { HealthCheck, HealthJob, SystemHealth } from "@/dto/health/health";

export type CheckTone = "ok" | "warning" | "down" | "off" | "unknown";

const KNOWN: ReadonlySet<string> = new Set(["ok", "warning", "down", "off"]);
const NO_ANSWER: ReadonlySet<string> = new Set(["failed", "timeout"]);

/**
 * How a check is shown. What couldn't be asked is "unknown": a status this
 * page doesn't know; one the API says it can't tell; and a setting of the
 * deployment whose service gave no answer, which that service's own line
 * says is down.
 */
export function toneOf({ status, code, group }: Pick<HealthCheck, "status" | "code" | "group">): CheckTone {
  if (!KNOWN.has(status)) return "unknown";
  if (status === "ok" || status === "off" || code === null) return status;
  return code === "unknown" || (group === "deployment" && NO_ANSWER.has(code)) ? "unknown" : status;
}

/** Late, or never run although it should run many times a day. On a new server the daily ones wait for their turn. */
export function inTrouble(job: HealthJob, health: SystemHealth): boolean {
  return job.status === "late" || (job.status === "never" && job.every_seconds < 3600 && health.status !== "ok");
}

export type Verdict =
  | { kind: "running" | "stopped" | "down" | "unknown" }
  | { kind: "attention"; count: number };

/**
 * The one sentence at the top. The worst comes first, and what isn't known is
 * never "running".
 */
export function verdictOf(health: SystemHealth): Verdict {
  const tones = health.checks.map((c) => ({ key: c.key, tone: toneOf(c) }));
  const down = tones.filter((c) => c.tone === "down");
  if (down.some((c) => c.key === "scheduler" || c.key === "worker")) return { kind: "stopped" };
  if (down.length > 0) return { kind: "down" };
  const unknown = tones.filter((c) => c.tone === "unknown").length;
  const count =
    tones.filter((c) => c.tone === "warning").length +
    health.jobs.filter((j) => inTrouble(j, health)).length +
    health.queues.filter((q) => q.status === "warning").length +
    health.failed_jobs.length +
    (health.stopped_workflows_24h ? 1 : 0);
  if (count > 0) return { kind: "attention", count: count + unknown };
  const known =
    health.status === "ok" && unknown === 0 && health.stopped_workflows_24h !== null &&
    health.jobs.every((j) => j.status === "ok" || j.status === "off" || j.status === "never");
  return { kind: known ? "running" : "unknown" };
}
