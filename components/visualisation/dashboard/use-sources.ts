"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { FilterOption } from "@/dto/results/results";
import type { FormSource } from "@/dto/visualisation/dashboard";
import { HttpError } from "@/services/http";
import { DashboardService } from "@/services/visualisation/dashboards";
import { mergeChoices, placesOf, placesQuery, type PlaceDimension } from "@/utils/visualisation/url-filters";
import { placeField, sourceFrom } from "@/utils/visualisation/source";
import { createLimiter } from "@/utils/visualisation/limiter";
import { inTurn } from "../use-query-result";

const service = new DashboardService();
const sourcesInTurn = createLimiter(4);

// null: the API said there is no such form, or not for this person
type Known<T> = Record<string, T | null>;

const isAnswer = (e: unknown) => e instanceof HttpError && (e.status === 403 || e.status === 404);

/**
 * Reads each thing once, by its key, and keeps it while the page is open. What
 * couldn't be read is in `failed`, not in `known`, until retry() gets it.
 */
function useEach<T>(keys: string[], read: (key: string, signal: AbortSignal) => Promise<T>) {
  const [known, setKnown] = useState<Known<T>>({});
  const [failed, setFailed] = useState<string[]>([]);
  const [times, setTimes] = useState(0);
  const done = useRef(new Set<string>());
  const wanted = keys.join(",");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    for (const key of wanted.split(",").filter(Boolean)) {
      if (done.current.has(key)) continue;
      read(key, signal)
        .catch((e) => {
          if (isAnswer(e)) return null;
          throw e;
        })
        .then((value) => {
          if (signal.aborted) return;
          done.current.add(key);
          setKnown((k) => ({ ...k, [key]: value }));
          setFailed((f) => f.filter((other) => other !== key));
        })
        .catch(() => {
          if (!signal.aborted) setFailed((f) => [...f.filter((other) => other !== key), key]);
        });
    }
    return () => controller.abort();
  }, [wanted, read, times]);

  return {
    known,
    failed: failed.filter((key) => keys.includes(key)),
    // reads them again; what is known stays until then
    again: useCallback((key: string) => {
      done.current.delete(key);
      setTimes((n) => n + 1);
    }, []),
    retry: useCallback(() => {
      setFailed([]);
      setTimes((n) => n + 1);
    }, []),
  };
}

const readSource = (key: string, signal: AbortSignal) => sourcesInTurn(() => service.source(sourceFrom(key), signal), signal);

/**
 * What can be charted of each source, by its key ("form:1"): undefined while it
 * isn't known, null when there is no such source for this person.
 */
export function useSources(keys: string[]) {
  const { known, failed, retry, again } = useEach<FormSource>(keys, readSource);
  return { sources: known, failed, retry, again };
}

// "form:12:unit". In the queue of the charts: it is the same kind of question
const readPlaces = async (key: string, signal: AbortSignal) => {
  const at = key.lastIndexOf(":");
  const source = sourceFrom(key.slice(0, at));
  const field = placeField(source, key.slice(at + 1) as PlaceDimension);
  if (!field) return [];
  return placesOf(await inTurn(() => service.query(placesQuery(source, field), [], signal), signal), field);
};

/**
 * The units, branches and employees that can be picked: those the responses
 * this person may see are counted under, and no other. Only the dimensions
 * asked for are read.
 */
export function usePlaces(
  sources: string[],
  dimensions: string[],
): { places: Record<PlaceDimension, FilterOption[]>; failed: boolean; retry: () => void } {
  const asked = (["unit", "branch", "employee"] as const).filter(
    (d) => dimensions.includes(d) || (d === "employee" && dimensions.includes("assignee")),
  );
  const { known, failed, retry } = useEach<FilterOption[]>(sources.flatMap((id) => asked.map((d) => `${id}:${d}`)), readPlaces);
  const of = (dimension: PlaceDimension) => mergeChoices(sources.map((id) => known[`${id}:${dimension}`] ?? []));
  return { places: { unit: of("unit"), branch: of("branch"), employee: of("employee") }, failed: failed.length > 0, retry };
}
