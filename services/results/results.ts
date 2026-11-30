import { HttpService } from "../http";
import type { ExportFormat, FilterOptions, ResultsFilters, ResultsOverview, ResultsSummary } from "@/dto/results/results";

export class ResultsService extends HttpService {
  async overview(formId: number, filters: ResultsFilters) {
    return this.post<ResultsOverview>("/results/overview", { form_id: formId, filters });
  }

  async summary(formId: number, filters: ResultsFilters) {
    return this.post<ResultsSummary>("/results/summary", { form_id: formId, filters });
  }

  async filterOptions(formId: number) {
    return this.get<FilterOptions>(`/results/forms/${formId}/filter-options`);
  }

  // one row per response; the API logs who exported what
  async export(formId: number, filters: ResultsFilters, format: ExportFormat) {
    return this.post<Blob>("/results/export", { form_id: formId, filters, format }, { responseType: "blob" });
  }
}
