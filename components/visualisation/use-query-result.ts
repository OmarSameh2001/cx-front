"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import type { FilterRequest, Query, QueryResult } from "@/dto/visualisation/dashboard";
import { HttpError } from "@/services/http";
import { DashboardService } from "@/services/visualisation/dashboards";
import { createLimiter } from "@/utils/visualisation/limiter";

const service = new DashboardService();
/** The charts of a page, and the choices of its filters, ask four at a time. */
export const inTurn = createLimiter(4);

export type QueryFailure =
  // the form was deleted, or isn't this person's to see: the API says the same
  | { kind: "missing" }
  | { kind: "failed"; message: string };

// an organisation's own database is asked a few things at a time; the rest is refused at once
const BUSY = "datasets.outside_busy";
const TRIES = 8;

/** Asks again in a while, as long as the answer is that it's busy. */
async function patiently<T>(ask: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let tried = 1; ; tried += 1) {
    try {
      return await ask();
    } catch (e) {
      if (signal.aborted || tried === TRIES || !(e instanceof HttpError) || e.code !== BUSY) throw e;
      // not all of a page's charts at the same moment again
      await new Promise((done) => setTimeout(done, 500 * tried + Math.random() * 500));
      if (signal.aborted) throw e;
    }
  }
}

interface Loaded {
  key: string;
  result: QueryResult | null;
  failure: QueryFailure | null;
}

/**
 * The answer to a query, asked again when the query or the filters change.
 * An older answer stays, marked `stale`, until the new one is there; one that
 * comes back late is dropped, and leaving stops the question. `query` null:
 * nothing is asked yet.
 */
export function useQueryResult({
  query, filters, delay = 0, queued = true, places = false, version = 0,
}: {
  query: Query | null;
  filters: FilterRequest[];
  // after the last change, before it is asked
  delay?: number;
  queued?: boolean;
  // for a map: also where the units are
  places?: boolean;
  // moved when a calculated measure changed: the query names it only by its id
  version?: number;
}) {
  const t = useTranslations("visualisation.widget");
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // by content: the page makes a new object on every edit
  const asked = query && JSON.stringify({ query, filters, places });
  const key = asked && `${attempt}|${version}|${asked}`;

  useEffect(() => {
    if (!asked || !key) return;
    const { query: sent, filters: following, places: located } = JSON.parse(asked) as { query: Query; filters: FilterRequest[]; places: boolean };
    const controller = new AbortController();
    const { signal } = controller;
    const ask = () => patiently(() => service.query(sent, following, signal, located), signal);
    const timer = setTimeout(() => {
      (queued ? inTurn(ask, signal) : ask())
        .then((result) => {
          if (!signal.aborted) setLoaded({ key, result, failure: null });
        })
        .catch((e) => {
          if (signal.aborted) return;
          const failure: QueryFailure =
            e instanceof HttpError && e.status === 404
              ? { kind: "missing" }
              : { kind: "failed", message: e instanceof Error ? e.message : t("failed") };
          // whatever the reason, the numbers of the question before don't stay
          setLoaded({ key, result: null, failure });
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [asked, key, delay, queued, t]);

  return {
    result: loaded?.result ?? null,
    failure: loaded?.failure ?? null,
    // nothing yet, or not what is asked now
    stale: key !== null && loaded?.key !== key,
    retry: () => setAttempt((n) => n + 1),
  };
}
