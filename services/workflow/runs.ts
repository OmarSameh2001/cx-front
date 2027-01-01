import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type { RunStatus, StuckRun, RunPath, WorkflowRun } from "@/dto/workflow/instance";

export class WorkflowRunService extends HttpService {
  // last changed first
  async list(params: { status?: RunStatus; limit: number; offset: number }) {
    const search = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
    if (params.status) search.set("status", params.status);
    return this.get<Page<WorkflowRun>>(`/workflow-instances?${search}`);
  }

  // those that don't go on by themselves
  async stuck(params: { limit: number; offset: number }) {
    return this.get<Page<StuckRun>>(`/workflow-instances/stuck?limit=${params.limit}&offset=${params.offset}`);
  }

  // stops it for good, with the runs it started; needs workflows:publish
  async cancel(id: number) {
    return this.post<unknown>(`/workflow-instances/${id}/cancel`, {});
  }

  // the steps it went through, on the drawing of its version
  async path(id: number) {
    return this.get<RunPath>(`/workflow-instances/${id}/path`);
  }

  // takes the step it failed at again; needs workflows:publish
  async retry(id: number) {
    return this.post<unknown>(`/workflow-instances/${id}/retry`, {});
  }
}
