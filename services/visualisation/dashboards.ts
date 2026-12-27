import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type {
  Chart,
  DashboardRead,
  DashboardSummary,
  DashboardWrite,
  FilterRequest,
  FormSource,
  Query,
  QueryResult,
  ReadyMade,
  SavedQuery,
  SourceForm,
} from "@/dto/visualisation/dashboard";

export class DashboardService extends HttpService {
  async list(params: { q?: string; limit?: number; offset?: number } = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") search.set(key, String(value));
    }
    const query = search.toString();
    return this.get<Page<DashboardSummary>>(`/dashboards${query ? `?${query}` : ""}`);
  }

  async getById(id: number) {
    return this.get<DashboardRead>(`/dashboards/${id}`);
  }

  async create(payload: DashboardWrite) {
    return this.post<DashboardRead>("/dashboards", payload);
  }

  // `etag`: as last read; a save over a newer dashboard is refused (409)
  async update(id: number, payload: Partial<DashboardWrite>, etag: string) {
    return this.patch<DashboardRead>(`/dashboards/${id}`, payload, { headers: { "If-Match": etag } });
  }

  async remove(id: number) {
    return this.delete<void>(`/dashboards/${id}`);
  }

  // the forms whose responses this person may see
  async sources() {
    return (await this.get<{ items: SourceForm[] }>("/dashboards/sources")).items;
  }

  async source(formId: number, signal?: AbortSignal) {
    return this.get<FormSource>(`/dashboards/sources/forms/${formId}`, { signal });
  }

  async query(query: Query, filters: FilterRequest[], signal?: AbortSignal) {
    return this.post<QueryResult>("/dashboards/query", { query, filters }, { signal });
  }

  // built on each call, nothing is saved
  async readyMade(formId: number) {
    return this.get<ReadyMade>(`/dashboards/ready-made/${formId}`);
  }

  async savedQueries(formId?: number) {
    return (await this.get<{ items: SavedQuery[] }>(`/dashboards/queries${formId ? `?form_id=${formId}` : ""}`)).items;
  }

  // the whole chart, so its type is kept with its query
  async saveQuery(name: string, definition: Chart) {
    return this.post<SavedQuery>("/dashboards/queries", { name, definition });
  }

  async removeQuery(id: number) {
    return this.delete<void>(`/dashboards/queries/${id}`);
  }
}
