import { HttpService } from "../http";
import type { LookupList, LookupListPayload, LookupListSummary } from "@/dto/lookup/lookup-list";

// The organisation's answer lists for picker questions (T2.10.10).
export class LookupListService extends HttpService {
  async list() {
    return this.get<LookupListSummary[]>("/lookup-lists");
  }

  async getById(id: number) {
    return this.get<LookupList>(`/lookup-lists/${id}`);
  }

  async create(payload: LookupListPayload) {
    return this.post<LookupList>("/lookup-lists", payload);
  }

  async update(id: number, payload: Partial<LookupListPayload>) {
    return this.patch<LookupList>(`/lookup-lists/${id}`, payload);
  }

  async remove(id: number) {
    return this.delete<void>(`/lookup-lists/${id}`);
  }
}
