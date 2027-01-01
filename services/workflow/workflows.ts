import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type { SimulationRequest, SimulationResult } from "@/dto/workflow/simulation";
import type {
  AffectedByForm,
  WorkflowCreate,
  WorkflowFormFields,
  WorkflowInputs,
  WorkflowIssue,
  WorkflowRead,
  WorkflowReferences,
  WorkflowStatus,
  WorkflowSummary,
  WorkflowTemplate,
  WorkflowUpdate,
  WorkflowVersionRead,
  WorkflowVersionSummary,
} from "@/dto/workflow/workflow";

export class WorkflowService extends HttpService {
  async list(params: { status?: WorkflowStatus; q?: string; limit?: number; offset?: number } = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") search.set(key, String(value));
    }
    const query = search.toString();
    return this.get<Page<WorkflowSummary>>(`/workflows${query ? `?${query}` : ""}`);
  }

  // documents to start from; one is made a workflow with create()
  async templates() {
    return this.get<WorkflowTemplate[]>("/workflows/templates");
  }

  // the live workflows and the dashboards that no longer fit the form as published
  async affectedByForm(formId: number) {
    return this.get<AffectedByForm>(`/workflows/affected-by-form/${formId}`);
  }

  async getById(id: number) {
    return this.get<WorkflowRead>(`/workflows/${id}`);
  }

  async create(payload: WorkflowCreate) {
    return this.post<WorkflowRead>("/workflows", payload);
  }

  // `etag`: the draft_etag last read; a save over a newer draft is refused (409)
  async update(id: number, payload: WorkflowUpdate, etag: string) {
    return this.patch<WorkflowRead>(`/workflows/${id}`, payload, { headers: { "If-Match": etag } });
  }

  // what the saved draft still needs before it can be published
  async check(id: number) {
    return (await this.post<{ issues: WorkflowIssue[] }>(`/workflows/${id}/check`, {})).issues;
  }

  // refused with the code "workflows.not_publishable" while check() finds something
  async publish(id: number, etag: string) {
    return this.post<WorkflowRead>(`/workflows/${id}/publish`, {}, { headers: { "If-Match": etag } });
  }

  // what a run would do; nothing is written or sent
  async simulate(id: number, payload: SimulationRequest) {
    return this.post<SimulationResult>(`/workflows/${id}/simulate`, payload);
  }

  // starts nothing new; what already runs goes on
  async retire(id: number) {
    return this.post<WorkflowRead>(`/workflows/${id}/retire`, {});
  }

  // newest first
  async versions(id: number) {
    return this.get<WorkflowVersionSummary[]>(`/workflows/${id}/versions`);
  }

  async version(id: number, number: number) {
    return this.get<WorkflowVersionRead>(`/workflows/${id}/versions/${number}`);
  }

  // the names of what the draft, or a published version, refers to by id
  async references(id: number, version?: number) {
    return this.get<WorkflowReferences>(`/workflows/${id}/references${version ? `?version=${version}` : ""}`);
  }

  // what the live version reads; 409 "workflows.not_live" when it isn't live
  async inputs(id: number) {
    return this.get<WorkflowInputs>(`/workflows/${id}/inputs`);
  }

  // what rules may read of a form; 404 when it isn't published
  async formFields(formId: number) {
    return this.get<WorkflowFormFields>(`/workflows/form-fields/${formId}`);
  }
}
