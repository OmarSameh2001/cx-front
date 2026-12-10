import type { PublicForm, PublicSubmitRequest } from "@/dto/public/public";
import type { EndingRead } from "@/dto/submission/submission";

// A kiosk tablet at a branch, answering one form (T2.10.18).
export interface Kiosk {
  id: number;
  name: string;
  form_id: number;
  form_name: string | null;
  unit_id: number;
  unit_name: string | null;
  reset_seconds: number;
  idle_seconds: number;
  is_active: boolean;
  paired: boolean;
  pairing_expires_at: string | null;
  paired_at: string | null;
  last_seen_at: string | null;
  created_at: string;
}

export interface KioskPayload {
  name: string;
  form_id: number;
  unit_id: number;
  reset_seconds?: number;
  idle_seconds?: number;
  is_active?: boolean;
}

export interface KioskPairingCode {
  code: string;
  expires_at: string;
}

// the tablet's side
export interface KioskInfo {
  name: string;
  branch_name: string;
  reset_seconds: number;
  idle_seconds: number;
  form_token: string;
}

export interface KioskForm {
  kiosk: KioskInfo;
  form: PublicForm;
}

export interface KioskSubmitRequest extends PublicSubmitRequest {
  // made on the tablet once per response: sent twice, it is kept once (T2.10.19)
  client_id: string;
  answered_at: string;
}

export interface KioskSubmitResponse {
  submission_id: number;
  duplicate?: boolean;
  ending?: EndingRead | null;
}
