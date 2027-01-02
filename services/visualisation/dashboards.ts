import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import { idOf, keyOf } from "@/utils/visualisation/source";
import type {
  BrokenWidget,
  CalculatedMeasure,
  Chart,
  ChartRecords,
  DashboardFile,
  DashboardLink,
  DashboardRead,
  DashboardSummary,
  DashboardWrite,
  FileFormat,
  FilterRequest,
  FormSource,
  Mark,
  MeasureDefinition,
  OtherSource,
  Query,
  QueryResult,
  ReadyMade,
  SavedQuery,
  Schedule,
  ScheduleWrite,
  Share,
  Sharing,
  Snapshot,
  Source,
  SourceForm,
  Visibility,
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

  // those forms, and the workflows, data tables and datasets they may chart (E4.6)
  async allSources() {
    return this.get<{ items: SourceForm[]; others: OtherSource[] }>("/dashboards/sources");
  }

  async source(source: Source, signal?: AbortSignal) {
    const kind = source.type === "form" ? "forms" : source.type;
    return this.get<FormSource>(`/dashboards/sources/${kind}/${idOf(source)}`, { signal });
  }

  // the charts that ask for something their source no longer has
  async broken(dashboardId: number) {
    return (await this.get<{ items: BrokenWidget[] }>(`/dashboards/${dashboardId}/broken`)).items;
  }

  async brokenBySource(source: Source) {
    return (await this.get<{ items: BrokenWidget[] }>(`/dashboards/sources/${source.type}/${idOf(source)}/broken`)).items;
  }

  // `places`: for a map, also where the units are
  async query(query: Query, filters: FilterRequest[], signal?: AbortSignal, places = false) {
    return this.post<QueryResult>("/dashboards/query", { query, filters, ...(places && { places }) }, { signal });
  }

  // the responses or runs behind a chart, or one mark of it, that this person may open
  async records(query: Query, filters: FilterRequest[], at: Mark, page: { limit: number; offset: number }, signal?: AbortSignal) {
    return this.post<ChartRecords>("/dashboards/records", { query, filters, at, ...page }, { signal });
  }

  async sharing(id: number) {
    return this.get<Sharing>(`/dashboards/${id}/sharing`);
  }

  async share(id: number, visibility: Visibility, shares: Pick<Share, "kind" | "id" | "can_edit">[], etag: string) {
    return this.put<Sharing>(`/dashboards/${id}/sharing`, { visibility, shares }, { headers: { "If-Match": etag } });
  }

  // ── links, files, schedules and snapshots (E4.9) ──

  async links(id: number) {
    return (await this.get<{ items: DashboardLink[] }>(`/dashboards/${id}/links`)).items;
  }

  async createLink(id: number, days: number) {
    return this.post<DashboardLink>(`/dashboards/${id}/links`, { days });
  }

  async revokeLink(id: number, linkId: number) {
    return this.delete<void>(`/dashboards/${id}/links/${linkId}`);
  }

  async byLink(token: string) {
    return this.get<DashboardRead>(`/dashboards/shared/${encodeURIComponent(token)}`);
  }

  // `query`: the filters, as the page's address holds them
  async createFile(id: number, format: FileFormat, query: string) {
    return this.post<DashboardFile>(`/dashboards/${id}/files`, { format, query });
  }

  async file(fileId: number) {
    return this.get<DashboardFile>(`/dashboards/files/${fileId}`);
  }

  async fileContent(fileId: number) {
    return this.get<Blob>(`/dashboards/files/${fileId}/content`, { responseType: "blob" });
  }

  async schedules(id: number) {
    return this.get<{ items: Schedule[]; timezone: string }>(`/dashboards/${id}/schedules`);
  }

  async createSchedule(id: number, payload: ScheduleWrite) {
    return this.post<Schedule>(`/dashboards/${id}/schedules`, payload);
  }

  async updateSchedule(id: number, scheduleId: number, payload: ScheduleWrite) {
    return this.put<Schedule>(`/dashboards/${id}/schedules/${scheduleId}`, payload);
  }

  async removeSchedule(id: number, scheduleId: number) {
    return this.delete<void>(`/dashboards/${id}/schedules/${scheduleId}`);
  }

  async snapshot(id: number) {
    return this.get<Snapshot>(`/dashboards/snapshots/${id}`);
  }

  async createMeasure(name: string, definition: MeasureDefinition) {
    return this.post<CalculatedMeasure>("/dashboards/measures", { name, definition });
  }

  async updateMeasure(id: number, name: string, definition: MeasureDefinition, etag: string) {
    return this.patch<CalculatedMeasure>(`/dashboards/measures/${id}`, { name, definition }, { headers: { "If-Match": etag } });
  }

  // `confirm`: also one that charts use, which then stop working
  async removeMeasure(id: number, confirm = false) {
    return this.delete<void>(`/dashboards/measures/${id}${confirm ? "?confirm=true" : ""}`);
  }

  // built on each call, nothing is saved
  async readyMade(formId: number) {
    return this.get<ReadyMade>(`/dashboards/ready-made/${formId}`);
  }

  async readyMadeWorkflow(workflowId: number) {
    return this.get<ReadyMade>(`/dashboards/ready-made/workflows/${workflowId}`);
  }

  async savedQueries(source?: Source) {
    const only = !source ? "" : source.type === "form" ? `?form_id=${source.form_id}` : `?source=${keyOf(source)}`;
    return (await this.get<{ items: SavedQuery[] }>(`/dashboards/queries${only}`)).items;
  }

  // the whole chart, so its type is kept with its query
  async saveQuery(name: string, definition: Chart) {
    return this.post<SavedQuery>("/dashboards/queries", { name, definition });
  }

  async removeQuery(id: number) {
    return this.delete<void>(`/dashboards/queries/${id}`);
  }
}
