import { useSyncExternalStore } from "react";
import bundled from "./manifest.json";
import { apiGet } from "../lib/api";

// Question counts per exam > subject > topic. Same shape the site always used.
export type Manifest = Record<string, Record<string, { total: number; topics: Record<string, number> }>>;

// What /api/manifest returns: counts only, plus a version that changes whenever questions are added or removed.
type ApiManifest =
  | { stamp: string; exams: Record<string, Record<string, Record<string, number>>>; revs: Record<string, string> }
  | { unchanged: true; stamp: string };

const KEY = "mc_manifest_v2";

function fromApi(exams: Record<string, Record<string, Record<string, number>>>): Manifest {
  const out: Manifest = {};
  for (const [exam, subjects] of Object.entries(exams)) {
    out[exam] = {};
    for (const [subject, topics] of Object.entries(subjects)) {
      out[exam][subject] = { total: Object.values(topics).reduce((a, b) => a + b, 0), topics };
    }
  }
  return out;
}

let stamp = "";
let revs: Record<string, string> = {};
let current: Manifest = bundled as Manifest; // snapshot taken at build time: the site works instantly, even offline

try {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { stamp: string; revs: Record<string, string>; data: Manifest } | null;
  if (saved && saved.stamp && saved.revs && saved.data) {
    stamp = saved.stamp;
    revs = saved.revs;
    current = saved.data;
  }
} catch {
  /* private mode / corrupt value: keep the bundled snapshot */
}

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
};

export function getManifest(): Manifest {
  return current;
}

/** Data version of everything, and of one subject. Used to build cacheable URLs. */
export const getStamp = (): string => stamp;
export const revOf = (exam: string, subject: string): string | undefined => revs[`${exam}/${subject}`];

/** React hook: re-renders when a newer manifest arrives. */
export function useManifest(): Manifest {
  return useSyncExternalStore(subscribe, getManifest, getManifest);
}

let lastCheck = 0;

/** Asks the API whether the question counts changed; downloads them only if the version differs. */
export async function refreshManifest(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastCheck < 10 * 60 * 1000) return;
  lastCheck = now;
  try {
    const r = await apiGet<ApiManifest>(`/api/v2/manifest?s=${stamp}`);
    if ("unchanged" in r) return;
    current = fromApi(r.exams);
    stamp = r.stamp;
    revs = r.revs;
    try { localStorage.setItem(KEY, JSON.stringify({ stamp, revs, data: current })); } catch { /* storage full or blocked */ }
    listeners.forEach((l) => l());
  } catch {
    /* offline or API down: keep what we have */
  }
}

export function installManifestRefresh(): void {
  void refreshManifest(true);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshManifest();
  });
}
