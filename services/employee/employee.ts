import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type {
  EmployeeBrief,
  EmployeeCreate,
  EmployeeRead,
  EmployeeSummary,
  EmployeeUpdate,
} from "@/dto/employee/employee";

export class EmployeeService extends HttpService {
  async list(params?: { limit?: number; offset?: number }) {
    const query = params
      ? "?" +
        Object.entries(params)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(
            ([k, v]) =>
              `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`
          )
          .join("&")
      : "";
    return this.get<Page<EmployeeSummary>>(`/employees${query}`);
  }

  async getById(id: number) {
    return this.get<EmployeeRead>(`/employees/${id}`);
  }

  async create(payload: EmployeeCreate) {
    return this.post<EmployeeRead>("/employees", payload);
  }

  async update(id: number, payload: EmployeeUpdate) {
    return this.patch<EmployeeRead>(`/employees/${id}`, payload);
  }

  // unfinished workflow tasks that only they can do. Asked on the way to a
  // save, which a slow answer must not hold up for long
  async openTasks(id: number) {
    return (await this.get<{ count: number }>(`/employees/${id}/open-tasks`, { signal: AbortSignal.timeout(6_000) })).count;
  }

  async remove(id: number) {
    return this.delete<void>(`/employees/${id}`);
  }

  // who reports to them directly, and their managers up the line (T2.5.3)
  async reports(id: number) {
    return this.get<EmployeeBrief[]>(`/employees/${id}/reports`);
  }

  async chain(id: number) {
    return this.get<EmployeeBrief[]>(`/employees/${id}/chain`);
  }
}
