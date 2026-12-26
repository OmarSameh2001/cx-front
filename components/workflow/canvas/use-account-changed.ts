"use client";

import { useSyncExternalStore } from "react";

/** Who is signed in, in this browser, now; undefined: nobody. */
export function signedInUserId(): number | undefined {
  try {
    return (JSON.parse(localStorage.getItem("user") ?? "null") as { id?: number } | null)?.id;
  } catch {
    return undefined;
  }
}

// another tab signed in or out; or Back brought the page as it was left, with
// what happened since then unheard
function subscribe(look: () => void) {
  window.addEventListener("storage", look);
  window.addEventListener("pageshow", look);
  return () => {
    window.removeEventListener("storage", look);
    window.removeEventListener("pageshow", look);
  };
}

/**
 * Whether someone else signed in, or this person signed out, in another tab
 * of this browser. The tabs share their session, so what is on the page would
 * be shown to, and saved as, somebody else.
 */
export function useAccountChanged(userId: number): boolean {
  return useSyncExternalStore(subscribe, () => signedInUserId() !== userId, () => false);
}
