// What a kiosk tablet keeps (T2.10.18, T2.10.19): its token, the last form it
// loaded (so it can start while offline) and the answers not sent yet.
// Each queued response keeps the id it was made with, so sending it again
// never makes a second response.

import type { KioskForm, KioskSubmitRequest } from "@/dto/kiosk/kiosk";

const TOKEN = "cx.kiosk.token";
const FORM = "cx.kiosk.form";
const QUEUE = "cx.kiosk.queue";
const DROPPED = "cx.kiosk.dropped";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export const kioskStore = {
  token: () => localStorage.getItem(TOKEN),
  setToken: (token: string) => localStorage.setItem(TOKEN, token),
  // unpaired: everything the tablet kept goes, except answers not sent yet
  forget: () => {
    localStorage.removeItem(TOKEN);
    localStorage.removeItem(FORM);
  },
  form: () => read<KioskForm | null>(FORM, null),
  setForm: (form: KioskForm) => localStorage.setItem(FORM, JSON.stringify(form)),
  queue: () => read<KioskSubmitRequest[]>(QUEUE, []),
  enqueue: (item: KioskSubmitRequest) => {
    const queue = read<KioskSubmitRequest[]>(QUEUE, []);
    if (!queue.some((q) => q.client_id === item.client_id)) queue.push(item);
    localStorage.setItem(QUEUE, JSON.stringify(queue));
  },
  remove: (clientId: string) => {
    const queue = read<KioskSubmitRequest[]>(QUEUE, []).filter((q) => q.client_id !== clientId);
    localStorage.setItem(QUEUE, JSON.stringify(queue));
  },
  // answers the server refused for good (the form closed, a changed question)
  dropped: () => read<number>(DROPPED, 0),
  addDropped: () => localStorage.setItem(DROPPED, String(read<number>(DROPPED, 0) + 1)),
};

/** An id for one response, made on the tablet. */
export function newClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Worth trying again later: no answer, too many at once, or the server failing. */
export function sendLater(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}
