import { HttpService } from "../http";
import type { FormGenerateRequest } from "@/dto/ai/form-generate";
import type { FormReviewRequest, FormReviewResponse } from "@/dto/ai/form-review";
import type { FormCreatePayload } from "@/dto/form/form";

export class AiService extends HttpService {
  // Drafts a form without saving it; can take 5–60s, sometimes ~2 min.
  // Errors arrive as HttpError: 503 "ai_unavailable", 502 "ai_generation_failed",
  // 422 invalid request (see .fields).
  async generateForm(req: FormGenerateRequest) {
    return this.post<FormCreatePayload>("/ai/forms/generate", req);
  }

  // What is wrong with the questions' wording (T2.10.14); nothing is changed.
  // Same errors as generateForm.
  async reviewForm(req: FormReviewRequest) {
    return this.post<FormReviewResponse>("/ai/forms/review", req);
  }
}
