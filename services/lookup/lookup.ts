import { HttpService } from "../http";
import type { LookupResult, PersonLookupResult, UnitLookupResult } from "@/dto/lookup/lookup";

function buildQuery(search?: string, limit = 20, extra: Record<string, string | undefined> = {}) {
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  params.set("limit", String(limit));
  for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
  return params.toString();
}

export class LookupService extends HttpService {
  // type "branch": branches only (T2.5.2); scope "assignable": only the units
  // the caller may put an employee in (their own unit and those under it)
  async units(search?: string, limit = 20, type?: string, scope?: "visible" | "assignable") {
    return this.get<UnitLookupResult[]>(`/lookups/units?${buildQuery(search, limit, { type, scope })}`);
  }

  async forms(search?: string, limit = 20) {
    return this.get<LookupResult[]>(`/lookups/forms?${buildQuery(search, limit)}`);
  }

  async roles(search?: string, limit = 20) {
    return this.get<LookupResult[]>(`/lookups/roles?${buildQuery(search, limit)}`);
  }

  // scope "organisation": everyone, for picking a manager or a unit head
  // (people who edit employees or units); otherwise the caller's units
  async employees(search?: string, limit = 20, scope?: "units" | "organisation") {
    return this.get<PersonLookupResult[]>(`/lookups/employees?${buildQuery(search, limit, { scope })}`);
  }

  async customers(search?: string, limit = 20) {
    return this.get<PersonLookupResult[]>(`/lookups/customers?${buildQuery(search, limit)}`);
  }
}
