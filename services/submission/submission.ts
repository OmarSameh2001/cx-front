import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type {
  BulkGrading,
  BulkGradingResponse,
  GradingUpdate,
  ReviewUpdate,
  RespondentForm,
  SubmissionDetail,
  SubmissionDraftUpdate,
  SubmissionEdit,
  SubmissionFinalize,
  SubmissionRead,
  SubmissionStartRequest,
  SubjectOption,
} from "@/dto/submission/submission";

function buildQuery(params?: Record<string, unknown>) {
  if (!params) return "";
  const entries = Object.entries(params).filter(
    ([, v]) => v !== undefined && v !== null && v !== ""
  );
  if (entries.length === 0) return "";
  return (
    "?" +
    entries
      .map(
        ([k, v]) =>
          `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`
      )
      .join("&")
  );
}

export class SubmissionService extends HttpService {
  async list(params?: {
    form_id?: number;
    mine_only?: boolean;
    status_in?: string;
    submitter_search?: string;
    // comma-separated: none, in_review, approved, rejected, overdue (T2.10.13)
    review_in?: string;
    // the results filters (T2.7.4)
    unit_id?: number;
    branch_id?: number;
    subject_employee_id?: number;
    submitted_from?: string;
    submitted_to?: string;
    min_score?: number;
    max_score?: number;
    sort_by?: string;
    sort_dir?: string;
    limit?: number;
    offset?: number;
  }) {
    return this.get<Page<SubmissionRead>>(`/submissions${buildQuery(params)}`);
  }

  async listMine(params?: {
    form_id?: number;
    status_in?: string;
    limit?: number;
    offset?: number;
  }) {
    return this.get<Page<SubmissionRead>>(
      `/submissions/mine${buildQuery(params)}`
    );
  }

  async getById(id: number) {
    return this.get<SubmissionRead>(`/submissions/${id}`);
  }

  // moves a finished response's review on (T2.10.13)
  async changeReview(id: number, payload: ReviewUpdate) {
    return this.put<SubmissionRead>(`/submissions/${id}/review`, payload);
  }

  async getDetail(id: number) {
    return this.get<SubmissionDetail>(`/submissions/${id}/detail`);
  }

  // the questions of an in-progress submission, without correct answers
  async getForm(id: number) {
    return this.get<RespondentForm>(`/submissions/${id}/form`);
  }

  async start(payload: SubmissionStartRequest) {
    return this.post<SubmissionRead>("/submissions/start", payload);
  }

  // who or which branch the caller's draft may be about (T2.5.1)
  async subjectOptions(id: number, kind: "employee" | "unit", search?: string) {
    return this.get<SubjectOption[]>(`/submissions/${id}/subject-options${buildQuery({ kind, search, limit: 20 })}`);
  }

  async saveDraft(id: number, payload: SubmissionDraftUpdate) {
    return this.patch<SubmissionRead>(`/submissions/${id}/draft`, payload);
  }

  async submit(id: number, payload: SubmissionFinalize) {
    return this.post<SubmissionRead>(`/submissions/${id}/submit`, payload);
  }

  // change a submitted response, within the form's edit window (T2.2.11)
  async edit(id: number, payload: SubmissionEdit) {
    return this.post<SubmissionRead>(`/submissions/${id}/edit`, payload);
  }

  // several responses graded at once (T2.11.16)
  async bulkGrade(payload: BulkGrading) {
    return this.post<BulkGradingResponse>("/submissions/grading/bulk", payload);
  }

  // what graders entered: points, comments and an override (T2.4.6)
  async grade(id: number, payload: GradingUpdate) {
    return this.put<SubmissionDetail>(`/submissions/${id}/grading`, payload);
  }

  async reveal(id: number) {
    return this.post<SubmissionRead>(`/submissions/${id}/reveal`, {});
  }

  async remove(id: number) {
    return this.delete<void>(`/submissions/${id}`);
  }
}
