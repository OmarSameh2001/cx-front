import { HTTP_ENV } from "@/utils/config/http-env";
import { toHttpError } from "../http";
import { currentLocale } from "@/i18n/client";
import type {
  PublicForm,
  PublicSubmitRequest,
  PublicSubmitResponse,
} from "@/dto/public/public";

const baseUrl = HTTP_ENV.API_URL ?? "";

async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw await toHttpError(res, `${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

export const PublicService = {
  async getForm(token: string): Promise<PublicForm> {
    // Accept-Language: the API's errors come back in the page's language
    const res = await fetch(`${baseUrl}/public/forms/${encodeURIComponent(token)}`, {
      headers: { "Accept-Language": currentLocale() },
    });
    return jsonOrThrow<PublicForm>(res);
  },
  async submit(
    token: string,
    payload: PublicSubmitRequest
  ): Promise<PublicSubmitResponse> {
    const res = await fetch(
      `${baseUrl}/public/forms/${encodeURIComponent(token)}/submit`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": currentLocale() },
        body: JSON.stringify(payload),
      }
    );
    return jsonOrThrow<PublicSubmitResponse>(res);
  },
};
