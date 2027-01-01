"use client";

import { useEffect, useState } from "react";

import type { TableRead } from "@/dto/data-table/data-table";
import { DataTableService } from "@/services/data-table/data-tables";
import { HttpError } from "@/services/http";

const service = new DataTableService();

// "hidden": the caller may not read it; "failed": it couldn't be read now
export type Target = TableRead | "hidden" | "failed";

/** The tables a definition links to, by id; one still being read has no entry. */
export function useTargets(table: TableRead): Record<number, Target> {
  const ids = [...new Set(table.definition.columns.flatMap((c) => (c.type === "link" && c.table_id ? [c.table_id] : [])))];
  const key = ids.join(",");
  const [targets, setTargets] = useState<Record<number, Target>>({});
  useEffect(() => {
    let cancelled = false;
    for (const id of key ? key.split(",").map(Number) : []) {
      service
        .getById(id)
        .then((read): Target => read)
        .catch((e): Target => (e instanceof HttpError && e.status === 404 ? "hidden" : "failed"))
        .then((target) => {
          if (!cancelled) setTargets((all) => ({ ...all, [id]: target }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [key, table.etag]);
  return targets;
}
