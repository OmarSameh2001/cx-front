// A random id this browser keeps for anonymous forms (T2.2.8), so "one
// response per person" can hold without knowing who answered. It names the
// browser, not the person, and is sent only to anonymous forms. Storage can
// be missing or throw (private mode); then each load gets a new id.

const KEY = "cx-respondent-id";

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID().replace(/-/g, "");
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

export function respondentId(): string {
  try {
    const known = window.localStorage.getItem(KEY);
    if (known && /^[A-Za-z0-9_-]{8,64}$/.test(known)) return known;
    const id = randomId();
    window.localStorage.setItem(KEY, id);
    return id;
  } catch {
    return randomId();
  }
}

// The link's query parameters, read in the browser (the respondent pages
// are client components).
export function linkParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(name);
}
