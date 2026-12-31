// User Query system: client for the public API Worker (Firebase ID token in the Authorization header).
import { API_BASE } from "./api";

export type QueryCategory = "question" | "explanation" | "factual" | "technical";
export type QueryStatus = "pending" | "in_progress" | "resolved" | "rejected";
export type Role = "user" | "editor" | "admin" | "superadmin";

export const QUERY_CATEGORIES: { value: QueryCategory; label: string }[] = [
  { value: "question", label: "Question error" },
  { value: "explanation", label: "Explanation error" },
  { value: "factual", label: "Factual error" },
  { value: "technical", label: "Technical error" },
];
export const categoryLabel = (c: string) => QUERY_CATEGORIES.find((x) => x.value === c)?.label ?? c;

export const ADMIN_BASE: string = (import.meta.env.VITE_ADMIN_BASE as string | undefined) ?? "https://admin.medicetamol.workers.dev";
export const MAX_DESCRIPTION = 2000;
export const MAX_REOPEN_MESSAGE = 500;
const MAX_SHOT_BYTES = 1.5 * 1024 * 1024;

export interface MyQuery {
  id: string;
  question_id: string;
  category: QueryCategory;
  description: string;
  status: QueryStatus;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  reopen_count: number;
  has_screenshot: boolean;
  can_reopen: boolean;
}
export interface BellItem {
  id: string;
  question_id: string;
  category: QueryCategory;
  status: QueryStatus;
  description: string;
  user_name: string;
  created_at: string;
}
export interface BellSummary {
  by_status: { pending: number; in_progress: number };
  by_category: Partial<Record<QueryCategory, number>>;
  open: number;
  items: BellItem[];
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function getIdToken(forceRefresh: boolean): Promise<string | null> {
  const [{ getAuth }, { app }] = await Promise.all([import("firebase/auth"), import("./firebase")]);
  const u = getAuth(app).currentUser;
  return u ? u.getIdToken(forceRefresh) : null;
}

async function authed(path: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getIdToken(attempt > 0);
    if (!token) throw new ApiError(401, "Please sign in again.");
    const res = await fetch(`${API_BASE}${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` } });
    if (res.status === 401 && attempt === 0) continue; // the cached token may have just expired: retry once with a fresh one
    if (!res.ok) {
      let msg = "Something went wrong. Please try again.";
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) msg = body.error;
      } catch {
        /* keep the default */
      }
      throw new ApiError(res.status, msg);
    }
    return res;
  }
  throw new ApiError(401, "Please sign in again.");
}

export async function fetchRole(): Promise<Role> {
  const r = (await (await authed("/api/me")).json()) as { role?: Role };
  return r.role === "editor" || r.role === "admin" || r.role === "superadmin" ? r.role : "user";
}
export async function fetchSummary(): Promise<BellSummary> {
  return (await (await authed("/api/queries/admin/summary")).json()) as BellSummary;
}
export async function fetchMine(): Promise<MyQuery[]> {
  return ((await (await authed("/api/queries/mine")).json()) as { queries: MyQuery[] }).queries;
}
export async function reopenQuery(id: string, message: string): Promise<void> {
  await authed(`/api/queries/${id}/reopen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) });
}
export async function submitQuery(input: { questionId: string; category: QueryCategory; description: string; image?: File | null }): Promise<{ id: string }> {
  const form = new FormData();
  form.set("question_id", input.questionId.trim().toUpperCase());
  form.set("category", input.category);
  form.set("description", input.description.trim());
  if (input.image) form.set("screenshot", input.image, input.image.name);
  return (await (await authed("/api/queries", { method: "POST", body: form })).json()) as { id: string };
}

// ---- screenshots: shrink in the browser before upload (the API accepts up to 1.5 MB of WebP / PNG / JPEG)
const OK_TYPES = ["image/webp", "image/png", "image/jpeg"];
const toBlob = (c: HTMLCanvasElement, type: string, q: number) => new Promise<Blob | null>((res) => c.toBlob(res, type, q));
function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that image."));
    };
    img.src = url;
  });
}
export async function compressImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image file.");
  if (file.size > 25 * 1024 * 1024) throw new Error("That image is too large. Choose one under 25 MB.");
  if (OK_TYPES.includes(file.type) && file.size <= 300 * 1024) return file;
  const img = await loadImage(file);
  const base = (file.name.replace(/\.[^.]+$/, "") || "screenshot").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
  let maxSide = 1600;
  for (let attempt = 0; attempt < 4; attempt++) {
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not process that image.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.82, 0.68, 0.5]) {
      let blob = await toBlob(canvas, "image/webp", q);
      if (!blob || blob.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", q); // browsers without WebP encoding
      if (blob && blob.size <= MAX_SHOT_BYTES * 0.93 && OK_TYPES.includes(blob.type)) {
        return new File([blob], `${base}.${blob.type === "image/webp" ? "webp" : "jpg"}`, { type: blob.type });
      }
    }
    maxSide = Math.round(maxSide * 0.75);
  }
  throw new Error("Could not shrink that image enough. Try a smaller screenshot.");
}

// ---- small local helpers
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!(s >= 0)) return new Date(iso).toLocaleDateString();
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 14) return `${Math.round(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}
export const formatWhen = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");

const safeGet = (s: Storage, k: string) => {
  try {
    return s.getItem(k);
  } catch {
    return null;
  }
};
const safeSet = (s: Storage, k: string, v: string) => {
  try {
    s.setItem(k, v);
  } catch {
    /* private mode / full: the feature just forgets */
  }
};
// has this device's user ever raised a query? only then do we check for outcomes
export const hasRaised = (uid: string) => safeGet(localStorage, `medicetamol:q:raised:${uid}`) === "1";
export const markRaised = (uid: string) => safeSet(localStorage, `medicetamol:q:raised:${uid}`, "1");
// newest resolved_at the user has seen (a server timestamp, so device clock skew cannot matter)
export const getSeen = (uid: string) => safeGet(localStorage, `medicetamol:q:seen:${uid}`) ?? "";
export const setSeen = (uid: string, v: string) => safeSet(localStorage, `medicetamol:q:seen:${uid}`, v);
export const newestClosed = (list: MyQuery[]) => list.reduce((m, q) => (q.resolved_at && (q.status === "resolved" || q.status === "rejected") && q.resolved_at > m ? q.resolved_at : m), "");
// role is asked once per browser-tab session
export async function roleOncePerSession(uid: string): Promise<Role> {
  const key = `medicetamol:q:role:${uid}`;
  const cached = safeGet(sessionStorage, key);
  if (cached === "user" || cached === "editor" || cached === "admin" || cached === "superadmin") return cached;
  const role = await fetchRole();
  safeSet(sessionStorage, key, role);
  return role;
}
