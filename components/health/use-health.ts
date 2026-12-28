"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { SystemHealth } from "@/dto/health/health";
import { HttpError } from "@/services/http";
import { SystemHealthService } from "@/services/health/health";

const service = new SystemHealthService();
export const REFRESH_MS = 30_000;

export type Reading =
  | { kind: "loading" }
  | { kind: "ok"; health: SystemHealth }
  // last: when the last answer came, if one did
  | { kind: "failed"; reason: "unreachable" | "error"; last: string | null }
  | { kind: "denied" };

/**
 * Reads the health now, every 30 seconds while the tab is in view, and when
 * it comes back into view. One that fails takes the place of the last good
 * one: old numbers that look fine are worse than none.
 */
export function useHealth(): { reading: Reading; busy: boolean; refresh: () => void } {
  const [reading, setReading] = useState<Reading>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const last = useRef<string | null>(null);

  const load = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    service
      .read()
      .then((health) => {
        last.current = health.checked_at;
        setReading({ kind: "ok", health });
      })
      .catch((e) => {
        const status = e instanceof HttpError ? e.status : 0;
        setReading(
          status === 403
            ? { kind: "denied" }
            : { kind: "failed", reason: status === 0 ? "unreachable" : "error", last: last.current },
        );
      })
      .finally(() => {
        inFlight.current = false;
        setBusy(false);
      });
  }, []);

  useEffect(() => {
    load();
    const look = () => {
      if (document.visibilityState === "visible") load();
    };
    const timer = setInterval(look, REFRESH_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [load]);

  const refresh = useCallback(() => {
    setBusy(true);
    load();
  }, [load]);

  return { reading, busy, refresh };
}
