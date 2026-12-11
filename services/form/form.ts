import type { LookupOption } from "@/dto/form/question-config";
import type { DryRunPayload, DryRunRead, LogicCheckRead } from "@/dto/form/logic-tools";
import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type {
  AssignedFormSummary,
  FormCreatePayload,
  FormRead,
  FormRegradeRead,
  FormSummary,
  MyStatus,
  PrefillLinkPayload,
  PrefillLinkRead,
  FormVersionDiff,
  FormVersionSummary,
} from "@/dto/form/form";

function buildQuery(params?: Record<string, unknown>) {
  if (!params) return "";
  const entries = Object.entries(params).filter(
    ([, v]) => v !== undefined && v !== null && v !== ""
  );
  if (entries.length === 0) return "";
  return (
    "?" +
    entries
      .map(
        ([k, v]) =>
          `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`
      )
      .join("&")
  );
}

export class FormService extends HttpService {
  async list(params?: {
    is_active?: boolean;
    is_archived?: boolean;
    submitter_type?: string;
    created_by?: number;
    name?: string;
    form_type?: string;
    limit?: number;
    offset?: number;
  }) {
    return this.get<Page<FormSummary>>(`/forms${buildQuery(params)}`);
  }

  async listAssignedToMe(params?: {
    my_status?: MyStatus;
    name?: string;
    form_type?: string;
    limit?: number;
    offset?: number;
  }) {
    return this.get<Page<AssignedFormSummary>>(
      `/forms/assigned-to-me${buildQuery(params)}`
    );
  }

  async getById(id: number) {
    return this.get<FormRead>(`/forms/${id}`);
  }

  // what a picker question offers someone answering it signed in (T2.10.10)
  // codes: instead of searching, the labels of answers already given
  async lookupOptions(
    formId: number,
    fieldId: number,
    params: { search?: string; country?: string | null; codes?: string[] }
  ) {
    const q = new URLSearchParams();
    if (params.search) q.set("search", params.search);
    if (params.country) q.set("country", params.country);
    for (const code of params.codes ?? []) q.append("codes", code);
    const qs = q.toString();
    return this.get<LookupOption[]>(`/forms/${formId}/lookup-options/${fieldId}${qs ? `?${qs}` : ""}`);
  }

  async create(payload: FormCreatePayload) {
    return this.post<FormRead>("/forms", payload);
  }

  // `etag`: the draft_etag last read; a save over a newer draft is refused (T2.10.11)
  async update(id: number, payload: Partial<FormCreatePayload>, etag?: string) {
    return this.patch<FormRead>(`/forms/${id}`, payload, etag ? { headers: { "If-Match": etag } } : undefined);
  }

  // the draft becomes the version respondents get (T1.5.3)
  async publish(id: number) {
    return this.post<FormRead>(`/forms/${id}/publish`, {});
  }

  async versions(id: number) {
    return this.get<FormVersionSummary[]>(`/forms/${id}/versions`);
  }

  // what a version changed from the one before it, or, against the draft,
  // what the draft changes on top of it
  async versionDiff(id: number, number: number, against?: "draft") {
    return this.get<FormVersionDiff>(`/forms/${id}/versions/${number}/diff${against ? `?against=${against}` : ""}`);
  }

  // the version's structure becomes the draft; respondents see nothing until it's published
  async restoreVersion(id: number, number: number) {
    return this.post<FormRead>(`/forms/${id}/versions/${number}/restore`, {});
  }

  // an inactive copy with no responses
  async duplicate(id: number) {
    return this.post<FormRead>(`/forms/${id}/duplicate`, {});
  }

  async activate(id: number) {
    return this.post<FormRead>(`/forms/${id}/activate`, {});
  }

  async deactivate(id: number) {
    return this.post<FormRead>(`/forms/${id}/deactivate`, {});
  }

  async revealResults(id: number) {
    return this.post<FormRead>(`/forms/${id}/reveal-results`, {});
  }

  async rotatePublicToken(id: number) {
    return this.post<FormRead>(`/forms/${id}/public-token`, {});
  }

  async revokePublicToken(id: number) {
    return this.delete<FormRead>(`/forms/${id}/public-token`);
  }

  // give older versions the published answer key and regrade every response (T2.4.7)
  async regrade(id: number) {
    return this.post<FormRegradeRead>(`/forms/${id}/regrade`, {});
  }

  // dead ends in the form's logic, as warnings (T2.11.12)
  async logicCheck(id: number, version: "draft" | "published" = "draft") {
    return this.get<LogicCheckRead>(`/forms/${id}/logic-check?version=${version}`);
  }

  // tries the form with these answers; nothing is saved (T2.10.26)
  async dryRun(id: number, payload: DryRunPayload) {
    return this.post<DryRunRead>(`/forms/${id}/dry-run`, payload);
  }

  // a signed link with hidden values and starting answers (T2.2.7)
  async createPrefillLink(id: number, payload: PrefillLinkPayload) {
    return this.post<PrefillLinkRead>(`/forms/${id}/prefill-links`, payload);
  }
}
