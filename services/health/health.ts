import { HttpService } from "../http";
import type { SystemHealth } from "@/dto/health/health";

// longer than the API's own checks may take together
const TIMEOUT_MS = 20_000;

export class SystemHealthService extends HttpService {
  // platform admins only. One that hangs counts as no answer: the page must
  // not go on showing what was true before
  async read() {
    return this.get<SystemHealth>("/system/health", { signal: AbortSignal.timeout(TIMEOUT_MS) });
  }
}
