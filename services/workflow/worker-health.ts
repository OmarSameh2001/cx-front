import { HttpService } from "../http";
import type { WorkerHealth } from "@/dto/workflow/worker-health";

export class WorkerHealthService extends HttpService {
  // platform admins only
  async read() {
    return this.get<WorkerHealth>("/jobs/health");
  }
}
