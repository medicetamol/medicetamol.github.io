// Every failure message a student sees. Plain words only: no codes, no technical terms.
export const OFFLINE = "You're offline. Reconnect to continue.";
export const BUSY = "Taking a short breather. Try again in a minute.";
export const GENERIC = "Something went wrong. Please try again.";
export const SUBJECTS_FAILED = "Couldn't load some subjects. Check your internet and try again.";
export const PICK_FAILED = "Couldn't pick your questions. Please try again.";

/** The right message for a failure. `fallback` describes what the student was doing. */
export function friendly(err?: unknown, fallback: string = GENERIC): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return OFFLINE;
  const status = (err as { status?: number } | undefined)?.status;
  const text = err instanceof Error ? err.message : "";
  if (status === 429 && /tomorrow/i.test(text)) return text; // daily limit: says when to come back
  if (status === 429 || text === "API 429") return BUSY;
  if (status === 401) return "Please sign in again.";
  // our server's own validation messages tell the student what to fix
  if ((status === 400 || status === 409 || status === 413) && !/invalid request|as a form|the form/i.test(text)) return text;
  return fallback;
}
