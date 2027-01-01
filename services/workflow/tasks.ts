import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type { RespondentForm } from "@/dto/submission/submission";
import type {
  TaskAnswerStart, TaskDecision, TaskHistoryEntry, TaskRead, TaskResubmit, TaskSummary,
} from "@/dto/workflow/task";

export class WorkflowTaskService extends HttpService {
  // "all" is the whole organisation's and needs workflows:read
  async list(params: { scope?: "mine" | "all"; status?: "open" | "done"; limit?: number; offset?: number } = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value));
    const query = search.toString();
    return this.get<Page<TaskSummary>>(`/workflow-tasks${query ? `?${query}` : ""}`);
  }

  async getById(id: number) {
    return this.get<TaskRead>(`/workflow-tasks/${id}`);
  }

  // everything this run of the workflow asked anyone, oldest first
  async history(id: number) {
    return this.get<TaskHistoryEntry[]>(`/workflow-tasks/${id}/history`);
  }

  // the form and answers of a response that was returned to the caller
  async form(id: number) {
    return this.get<RespondentForm>(`/workflow-tasks/${id}/form`);
  }

  async claim(id: number) {
    return this.post<TaskRead>(`/workflow-tasks/${id}/claim`, {});
  }

  async decide(id: number, payload: TaskDecision) {
    return this.post<TaskRead>(`/workflow-tasks/${id}/decide`, payload);
  }

  async resubmit(id: number, payload: TaskResubmit) {
    return this.post<TaskRead>(`/workflow-tasks/${id}/resubmit`, payload);
  }

  // starts filling in the form a task asks for, or goes on with it. It is then
  // saved and sent like any other response
  async answer(id: number) {
    return this.post<TaskAnswerStart>(`/workflow-tasks/${id}/answer`, {});
  }

  // stops and restarts the deadline's clock, for every open task of the round
  async pause(id: number) {
    return this.post<TaskRead>(`/workflow-tasks/${id}/pause`, {});
  }

  async resume(id: number) {
    return this.post<TaskRead>(`/workflow-tasks/${id}/resume`, {});
  }

  // needs workflows:publish
  async reassign(id: number, employeeId: number) {
    return this.post<TaskRead>(`/workflow-tasks/${id}/reassign`, { employee_id: employeeId });
  }
}
