import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type {
  UnitCreate,
  UnitRead,
  UnitSummary,
  UnitUpdate,
} from "@/dto/unit/unit";

export class UnitService extends HttpService {
  async list(organisationId: number, params?: { limit?: number; offset?: number }) {
    const entries: [string, string][] = [
      ["organisation_id", String(organisationId)],
    ];
    if (params?.limit !== undefined) entries.push(["limit", String(params.limit)]);
    if (params?.offset !== undefined) entries.push(["offset", String(params.offset)]);
    const query = "?" + entries.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    return this.get<Page<UnitSummary>>(`/units${query}`);
  }

  async create(payload: UnitCreate) {
    const unit = await this.post<UnitRead>("/units", payload);
    await this.renewSession();
    return unit;
  }

  async update(id: number, organisationId: number, payload: UnitUpdate) {
    const unit = await this.patch<UnitRead>(
      `/units/${id}?organisation_id=${organisationId}`,
      payload
    );
    // moved under another unit: whose units it counts among changes
    if (payload.parent_unit_id !== undefined) await this.renewSession();
    return unit;
  }

  async remove(id: number, organisationId: number) {
    await this.delete<void>(`/units/${id}?organisation_id=${organisationId}`);
    await this.renewSession();
  }
}
