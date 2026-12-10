import { HttpService } from "../http";
import type {
  Kiosk,
  KioskForm,
  KioskPairingCode,
  KioskPayload,
  KioskSubmitRequest,
  KioskSubmitResponse,
} from "@/dto/kiosk/kiosk";

// Staff: the organisation's kiosk tablets (T2.10.18).
export class KioskService extends HttpService {
  async list() {
    return this.get<Kiosk[]>("/kiosks");
  }

  async create(payload: KioskPayload) {
    return this.post<Kiosk>("/kiosks", payload);
  }

  async update(id: number, payload: Partial<KioskPayload>) {
    return this.patch<Kiosk>(`/kiosks/${id}`, payload);
  }

  async startPairing(id: number) {
    return this.post<KioskPairingCode>(`/kiosks/${id}/pairing`, {});
  }

  async remove(id: number) {
    return this.delete<void>(`/kiosks/${id}`);
  }
}

// The tablet: no sign-in and no cookies, its own token instead.
const NO_COOKIES = { credentials: "omit" as const };

export class KioskDeviceService extends HttpService {
  constructor() {
    // the tablet's offline queue does its own retrying
    super(undefined, { attempts: 1 });
  }

  async pair(code: string) {
    return this.post<{ device_token: string }>("/public/kiosk/pair", { code }, NO_COOKIES);
  }

  async load(token: string) {
    return this.get<KioskForm>("/public/kiosk", { ...NO_COOKIES, headers: { "X-Kiosk-Token": token } });
  }

  async submit(token: string, payload: KioskSubmitRequest) {
    return this.post<KioskSubmitResponse>("/public/kiosk/submit", payload, {
      ...NO_COOKIES,
      headers: { "X-Kiosk-Token": token },
    });
  }
}
