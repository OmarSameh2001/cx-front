"use client";

import { useEffect, useState } from "react";

import { HttpError } from "@/services/http";

export type Opened<T> = { state: "loading" } | { state: "gone" } | { state: "failed"; message: string } | { state: "ready"; read: T };

/** Reads one thing when the page opens. `gone`: the API says it isn't there, or not for this person. */
export function useOpened<T>(read: () => Promise<T>): { opened: Opened<T>; retry: () => void } {
  const [opened, setOpened] = useState<Opened<T>>({ state: "loading" });
  const [times, setTimes] = useState(0);
  useEffect(() => {
    let cancelled = false;
    read()
      .then((found) => !cancelled && setOpened({ state: "ready", read: found }))
      .catch((e) => {
        if (cancelled) return;
        const gone = e instanceof HttpError && [403, 404, 422].includes(e.status);
        setOpened(gone ? { state: "gone" } : { state: "failed", message: e instanceof Error ? e.message : "" });
      });
    return () => {
      cancelled = true;
    };
  }, [read, times]);
  return {
    opened,
    retry: () => {
      setOpened({ state: "loading" });
      setTimes((n) => n + 1);
    },
  };
}
