// v2 loading: light lists first, full questions in blocks of 10.
// Every function throws on failure, so a screen can offer retry and never skips a question silently.
import type { PYQQuestion } from "../types";
import { API_BASE } from "../lib/api";
import { auth } from "../lib/auth";
import { decode } from "../lib/codec";
import { readSaved, save } from "../lib/blockStore";
import { getStamp, revOf, refreshManifest } from "./manifestStore";
import { toQuestion, type ApiQuestion } from "./questions";

export const BLOCK = 10;
export type LightQuestion = { id: string; topicId: string; year: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const memo = new Map<string, Promise<unknown>>();

/** Screens can show "please wait" while the rate limit cools down. */
export const limitListeners = new Set<(waiting: boolean) => void>();
const tellWaiting = (w: boolean) => limitListeners.forEach((l) => l(w));

class Stale extends Error {}

async function request(path: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response | null = null;
    // no internet: say so at once instead of retrying
    if (navigator.onLine === false) throw new Error("offline");
    try {
      const token = await auth.currentUser?.getIdToken();
      res = await fetch(`${API_BASE}/api/v2/${path}`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
    } catch (err) {
      if (attempt >= 2) throw err;
    }
    if (res?.ok) return res;
    if (res?.status === 409) throw new Stale();
    if (res && res.status !== 429 && res.status < 500) throw new Error(`API ${res.status}`);
    if (attempt >= 2) throw new Error(`API ${res?.status ?? "offline"}`);
    if (res?.status === 429) {
      tellWaiting(true);
      await sleep(Number(res.headers.get("Retry-After") || 30) * 1000);
      tellWaiting(false);
    } else await sleep(1000 * (attempt + 1));
  }
}

/** Runs once per key; a failure is forgotten so it can be retried. */
function once<T>(key: string, load: () => Promise<T>): Promise<T> {
  let p = memo.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load();
    memo.set(key, p);
    p.catch(() => memo.delete(key));
  }
  return p;
}

/** If the data changed under us (409), refresh the manifest and try once more. */
async function fresh<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!(err instanceof Stale)) throw err;
    await refreshManifest(true);
    return run();
  }
}

async function encoded<T>(path: string, rev: string, parse: (text: string) => T): Promise<T> {
  let bytes = await readSaved(path);
  if (!bytes) {
    bytes = await (await request(path)).arrayBuffer();
    void save(path, bytes);
  }
  return parse(await decode(bytes, rev));
}

const questionsOf = (text: string) => (JSON.parse(text) as { questions: ApiQuestion[] }).questions.map(toQuestion);

const revKey = (exam: string, subject: string) => `mc_rev:${exam}/${subject}`;

async function subjectRev(exam: string, subject: string): Promise<string | undefined> {
  // offline: use the version saved on this device, even if newer questions exist
  if (navigator.onLine === false) {
    const saved = localStorage.getItem(revKey(exam, subject));
    if (saved) return saved;
  }
  if (!revOf(exam, subject)) await refreshManifest(true);
  if (!getStamp()) throw new Error("offline");
  return revOf(exam, subject);
}

/** Ids, topics and years of a subject in serial order: for counts, filters and the navigator. */
export function getList(exam: string, subject: string): Promise<LightQuestion[]> {
  return fresh(async () => {
    const r = await subjectRev(exam, subject);
    if (!r) return [];
    const path = `list?${new URLSearchParams({ exam, subject, r })}`;
    return once(path, async () => {
      // saved on the device, so a subject opened before still opens offline
      let bytes = await readSaved(path);
      if (!bytes) {
        bytes = await (await request(path)).arrayBuffer();
        void save(path, bytes);
      }
      const rows = JSON.parse(new TextDecoder().decode(bytes)) as [string, string, number | null][];
      try { localStorage.setItem(revKey(exam, subject), r); } catch { /* storage full or blocked */ }
      return rows.map(([id, topicId, year]) => ({ id, topicId, year: year ?? 0 }));
    });
  });
}

/** Block n (0-based) of a subject, or of one topic of it. */
export function getBlock(exam: string, subject: string, n: number, topic?: string): Promise<PYQQuestion[]> {
  return fresh(async () => {
    const r = await subjectRev(exam, subject);
    if (!r) return [];
    const params = new URLSearchParams({ exam, subject, ...(topic ? { topic } : {}), r, n: String(n) });
    const path = `block?${params}`;
    return once(path, () => encoded(path, r, questionsOf));
  });
}

/** Up to any number of ids, fetched 10 at a time, returned in the order asked. */
export async function getByIds(ids: string[]): Promise<PYQQuestion[]> {
  if (!getStamp()) await refreshManifest(true);
  const found = new Map<string, PYQQuestion>();
  for (let i = 0; i < ids.length; i += BLOCK) {
    const part = ids.slice(i, i + BLOCK).sort();
    const list = await fresh(() => {
      const r = getStamp();
      const path = `ids?${new URLSearchParams({ ids: part.join(","), r })}`;
      return once(path, () => encoded(path, r, questionsOf));
    });
    list.forEach((q) => found.set(q.id, q));
  }
  return ids.map((id) => found.get(id)).filter((q): q is PYQQuestion => !!q);
}

/** Exam, subject, topic and year for ids from mixed subjects (bookmarks, shared modules). */
export async function getMeta(ids: string[]) {
  const out: (LightQuestion & { exam: string; subjectId: string })[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const res = await request(`meta?${new URLSearchParams({ ids: ids.slice(i, i + 100).join(",") })}`);
    const rows = (await res.json()) as [string, string, string, string, number | null][];
    out.push(...rows.map(([id, exam, subjectId, topicId, year]) => ({ id, exam, subjectId, topicId, year: year ?? 0 })));
  }
  return out;
}

/** Random question ids for a custom module. */
export async function pickIds(selections: string[], n: number): Promise<string[]> {
  const res = await request(`pick?${new URLSearchParams({ t: selections.join(","), n: String(n) })}`);
  return ((await res.json()) as { ids: string[] }).ids;
}

export function getLong(id: string): Promise<string> {
  return fresh(async () => {
    if (!getStamp()) await refreshManifest(true);
    const r = getStamp();
    const path = `long/${encodeURIComponent(id)}?${new URLSearchParams({ r })}`;
    return once(path, () => encoded(path, r, (t) => t));
  });
}

/** Plain JSON from /api/v2, with the same retry and rate-limit waiting (used by PYQ papers). */
export async function getJson<T>(path: string): Promise<T> {
  return (await (await request(path)).json()) as T;
}
