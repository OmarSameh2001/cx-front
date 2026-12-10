import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type {
  CustomerAssignment,
  CustomerAssignmentResult,
  CustomerCreate,
  CustomerRead,
  CustomerSummary,
  CustomerUpdate,
  InvitationsPayload,
  InvitationsResult,
} from "@/dto/customer/customer";
import type { SubmissionRead } from "@/dto/submission/submission";

function query(params: Record<string, string | number | undefined | null>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

export class CustomerService extends HttpService {
  async list(params: { search?: string; limit?: number; offset?: number } = {}) {
    return this.get<Page<CustomerSummary>>(`/customers${query(params)}`);
  }

  async getById(id: number) {
    return this.get<CustomerRead>(`/customers/${id}`);
  }

  async create(payload: CustomerCreate) {
    return this.post<CustomerRead>("/customers", payload);
  }

  async update(id: number, payload: CustomerUpdate) {
    return this.patch<CustomerRead>(`/customers/${id}`, payload);
  }

  async remove(id: number) {
    return this.delete<void>(`/customers/${id}`);
  }

  async responses(id: number, params: { limit?: number; offset?: number } = {}) {
    return this.get<Page<SubmissionRead>>(`/customers/${id}/responses${query(params)}`);
  }

  async assignments(id: number, params: { limit?: number; offset?: number } = {}) {
    return this.get<Page<CustomerAssignment>>(`/customers/${id}/form-assignments${query(params)}`);
  }

  // --- a form's customers (T2.5.7) ---
  async formAssignments(formId: number, params: { status?: string; limit?: number; offset?: number } = {}) {
    return this.get<Page<CustomerAssignment>>(`/forms/${formId}/customer-assignments${query(params)}`);
  }

  async assign(formId: number, customerIds: number[], dueAt?: string | null) {
    return this.post<CustomerAssignmentResult>(`/forms/${formId}/customer-assignments`, {
      customer_ids: customerIds,
      due_at: dueAt || null,
    });
  }

  // email assigned customers their personal links (T2.6.2)
  async invite(formId: number, payload: InvitationsPayload) {
    return this.post<InvitationsResult>(`/forms/${formId}/customer-assignments/invitations`, payload);
  }

  async unassign(formId: number, assignmentId: number) {
    return this.delete<void>(`/forms/${formId}/customer-assignments/${assignmentId}`);
  }
}

// The personal link of an assignment, on the given origin (the organisation's
// own domain, see usePublicOrigin) or this site.
export function inviteLink(a: CustomerAssignment, origin?: string | null): string | null {
  if (!a.public_token || !a.invite_token || typeof window === "undefined") return null;
  return `${origin ?? window.location.origin}/public/form/${a.public_token}?invite=${encodeURIComponent(a.invite_token)}`;
}
