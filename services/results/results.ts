import { HttpService } from "../http";
import type { ChartChoices, ChartKind, ExportFormat, FilterOptions, ResultsFilters, ResultsOverview, ResultsSummary } from "@/dto/results/results";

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

  // which charts the results show for each question (T4.8.2)
  async charts(formId: number) {
    return this.get<ChartChoices>(`/results/forms/${formId}/charts`);
  }

  async saveCharts(formId: number, choices: { questions: Record<string, ChartKind[]>; hidden_sections: number[] }, etag: string) {
    return this.put<ChartChoices>(`/results/forms/${formId}/charts`, choices, { headers: { "If-Match": etag } });
  }

  // one row per response; the API logs who exported what
  async export(formId: number, filters: ResultsFilters, format: ExportFormat) {
    return this.post<Blob>("/results/export", { form_id: formId, filters, format }, { responseType: "blob" });
  }
}
