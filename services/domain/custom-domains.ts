import { HttpService } from "../http";
import type { CustomDomain } from "@/dto/domain/custom-domain";

// The organisation's own domains for public form links (T2.10.17).
export class CustomDomainService extends HttpService {
  async list() {
    return this.get<CustomDomain[]>("/custom-domains");
  }

  async add(hostname: string) {
    return this.post<CustomDomain>("/custom-domains", { hostname });
  }

  async check(id: number) {
    return this.post<CustomDomain>(`/custom-domains/${id}/check`, {});
  }

  async remove(id: number) {
    return this.delete<void>(`/custom-domains/${id}`);
  }
}
