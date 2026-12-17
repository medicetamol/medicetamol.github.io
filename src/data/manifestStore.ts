import { useSyncExternalStore } from "react";
import bundled from "./manifest.json";
import { apiGet } from "../lib/api";

// Question counts per exam > subject > topic. Same shape the site always used.
export type Manifest = Record<string, Record<string, { total: number; topics: Record<string, number> }>>;

// What /api/manifest returns: counts only, plus a version that changes whenever questions are added or removed.
type ApiManifest = { version: number; exams: Record<string, Record<string, Record<string, number>>> } | { unchanged: true; version: number };

const KEY = "mc_manifest_v1";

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

let version = 0;
let current: Manifest = bundled as Manifest; // snapshot taken at build time: the site works instantly, even offline

try {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { version: number; data: Manifest } | null;
  if (saved && typeof saved.version === "number" && saved.data) {
    version = saved.version;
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
    const r = await apiGet<ApiManifest>(`/api/manifest?v=${version}`);
    if ("unchanged" in r) return;
    current = fromApi(r.exams);
    version = r.version;
    try { localStorage.setItem(KEY, JSON.stringify({ version, data: current })); } catch { /* storage full or blocked */ }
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
