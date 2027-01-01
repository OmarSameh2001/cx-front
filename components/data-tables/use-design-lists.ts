"use client";

import { useCallback, useEffect, useState } from "react";

import type { TableSummary } from "@/dto/data-table/data-table";
import type { LookupResult } from "@/dto/lookup/lookup";
import { DataTableService } from "@/services/data-table/data-tables";
import { LookupService } from "@/services/lookup/lookup";

const tables = new DataTableService();
const lookups = new LookupService();
// as many as one request gives
const LIMIT = 100;

async function allTables(): Promise<TableSummary[]> {
  const found: TableSummary[] = [];
  for (let offset = 0; offset < 1000; offset += LIMIT) {
    const page = await tables.list({ limit: LIMIT, offset });
    found.push(...page.items);
    if (found.length >= page.total) break;
  }
  return found;
}

/** What a design names: the tables a link can go to, and the roles. */
export function useDesignLists() {
  const [lists, setLists] = useState<{ tables: TableSummary[]; roles: LookupResult[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    return Promise.all([allTables(), lookups.roles(undefined, LIMIT)])
      .then(([found, roles]) => {
        setLists({ tables: found, roles });
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { lists, failed, reload: load };
}
