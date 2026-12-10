import type { LookupOption } from "@/dto/form/question-config";
import { HttpService } from "../http";
import type {
  PublicDraft,
  PublicDraftCustomer,
  PublicDraftRead,
  PublicDraftSave,
  PublicForm,
  PublicResponse,
  PublicSubmitRequest,
  PublicSubmitResponse,
} from "@/dto/public/public";

// Public links take no sign-in: no cookies are sent, so a signed-in
// employee answering a public form stays anonymous to it.
const NO_COOKIES = { credentials: "omit" as const };

const enc = encodeURIComponent;

function query(params: Record<string, string | null | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v) as [string, string][];
  return entries.length ? "?" + new URLSearchParams(entries).toString() : "";
}

export class PublicService extends HttpService {
  // attempt: keeps a shuffled order through a reload; prefill: a signed prefilled link;
  // invite: an assigned customer's personal link (T2.5.7)
  async getForm(token: string, params?: { attempt?: string | null; prefill?: string | null; invite?: string | null }) {
    return this.get<PublicForm>(`/public/forms/${enc(token)}${query(params ?? {})}`, NO_COOKIES);
  }

  // what a picker question offers (T2.10.10)
  // codes: instead of searching, the labels of answers already given
  async lookupOptions(
    token: string,
    fieldId: number,
    params: { search?: string; country?: string | null; codes?: string[] }
  ) {
    const q = query({ search: params.search || null, country: params.country ?? null });
    const codes = (params.codes ?? []).map((c) => `codes=${encodeURIComponent(c)}`).join("&");
    const qs = codes ? (q ? `${q}&${codes}` : `?${codes}`) : q;
    return this.get<LookupOption[]>(`/public/forms/${enc(token)}/lookup-options/${fieldId}${qs}`, NO_COOKIES);
  }

  async submit(token: string, payload: PublicSubmitRequest) {
    return this.post<PublicSubmitResponse>(`/public/forms/${enc(token)}/submit`, payload, NO_COOKIES);
  }

  // save and continue later (T2.2.5)
  async saveDraft(token: string, payload: PublicDraftSave) {
    return this.post<PublicDraftRead>(`/public/forms/${enc(token)}/drafts`, payload, NO_COOKIES);
  }

  async getDraft(token: string, resumeToken: string) {
    return this.get<PublicDraft>(`/public/forms/${enc(token)}/drafts/${enc(resumeToken)}`, NO_COOKIES);
  }

  async updateDraft(
    token: string,
    resumeToken: string,
    payload: { customer?: PublicDraftCustomer | null; answers: Record<string, unknown> }
  ) {
    return this.put<PublicDraftRead>(
      `/public/forms/${enc(token)}/drafts/${enc(resumeToken)}`,
      payload,
      NO_COOKIES
    );
  }

  // changing a submitted response (T2.2.11)
  async getResponse(token: string, editToken: string) {
    return this.get<PublicResponse>(`/public/forms/${enc(token)}/responses/${enc(editToken)}`, NO_COOKIES);
  }

  async editResponse(token: string, editToken: string, answers: Record<string, unknown>) {
    return this.put<PublicSubmitResponse>(
      `/public/forms/${enc(token)}/responses/${enc(editToken)}`,
      { answers },
      NO_COOKIES
    );
  }
}
