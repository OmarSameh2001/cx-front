import { HttpService } from "../http";
import type { AuditCatalogue, AuditPage, AuditQuery } from "@/dto/audit/audit";

function toQuery(params: AuditQuery): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) value.forEach((v) => search.append(key, String(v)));
    else search.append(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export class AuditService extends HttpService {
  async list(params: AuditQuery = {}) {
    return this.get<AuditPage>(`/audit/events${toQuery(params)}`);
  }

  // entries with no organisation; platform admins only
  async listPlatform(params: AuditQuery = {}) {
    return this.get<AuditPage>(`/audit/platform-events${toQuery(params)}`);
  }

  // the entries these filters find, as CSV; truncated: there were more than one file holds
  async export(params: AuditQuery = {}) {
    const query = toQuery({ ...params, cursor: undefined, limit: undefined });
    const res = await this.get<Response>(`/audit/export${query ? `${query}&` : "?"}format=csv`, { responseType: "response" });
    return { file: await res.blob(), truncated: res.headers.get("X-Truncated") === "true" };
  }

  // one record's change log, for anyone who may open the record
  async recordHistory(entityType: string, entityId: number, cursor?: string) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return this.get<AuditPage>(`/audit/records/${entityType}/${entityId}${query}`);
  }

  async catalogue() {
    return this.get<AuditCatalogue>("/audit/catalogue");
  }
}
