import { showErrorToast } from "@/utils/toaster/toaster";

// The API refused a write because the organisation's subscription ended. One
// toast (the message arrives in the page's language) and a window event, so
// the banner shows at once, whichever page or service made the request.
export const SUBSCRIPTION_EXPIRED_EVENT = "cx:subscription-expired";

let lastShown = 0;

export function announceSubscriptionExpired(message: string): void {
  if (typeof window === "undefined") return;
  // a page that fires several writes shows it once
  if (Date.now() - lastShown > 4000) {
    lastShown = Date.now();
    showErrorToast(message, 7000);
  }
  window.dispatchEvent(new CustomEvent(SUBSCRIPTION_EXPIRED_EVENT));
}
