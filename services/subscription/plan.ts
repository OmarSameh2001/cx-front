import { HttpService } from "../http";
import type { Plan, PlanInput } from "@/dto/subscription/subscription";

// The platform's subscription plans (platform admins only).
export class PlanService extends HttpService {
  async list() {
    return this.get<Plan[]>("/subscription-plans");
  }

  async create(payload: PlanInput) {
    return this.post<Plan>("/subscription-plans", payload);
  }

  async update(id: number, payload: Partial<PlanInput>) {
    return this.patch<Plan>(`/subscription-plans/${id}`, payload);
  }

  async remove(id: number) {
    return this.delete<void>(`/subscription-plans/${id}`);
  }
}
