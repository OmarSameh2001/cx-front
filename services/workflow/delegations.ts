import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type { Delegation, DelegationCreate } from "@/dto/workflow/delegation";
import type { LookupResult } from "@/dto/lookup/lookup";

export class DelegationService extends HttpService {
  // "all" is the whole organisation's and needs an admin
  async list(params: { scope: "mine" | "all"; ended: boolean; limit: number; offset: number }) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) search.set(key, String(value));
    return this.get<Page<Delegation>>(`/delegations?${search.toString()}`);
  }

  // what the scope may be chosen from; no employeeId: the caller's own
  async workflows(employeeId?: number) {
    return this.get<LookupResult[]>(`/delegations/workflows${employeeId ? `?employee_id=${employeeId}` : ""}`);
  }

  async create(payload: DelegationCreate) {
    return this.post<Delegation>("/delegations", payload);
  }

  async end(id: number) {
    return this.post<Delegation>(`/delegations/${id}/end`, {});
  }
}
