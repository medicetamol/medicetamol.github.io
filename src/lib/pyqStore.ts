// PYQ attempts. localStorage is written on every change (synchronous, so it survives a closed tab);
// Firestore gets one compact record per attempt at users/{uid}/pyqAttempts/{id}, only on submit and on leave.
import { collection, doc, getDocs, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import type { Marking, Section } from "../data/pyq";
import type { Exam } from "../types";

export type Part = { score: number; correct: number; wrong: number; timeTaken: number };
export interface CloudAttempt {
  paper: string; exam: Exam; version: number; attempt: number; mode: "full" | "parts";
  state: "active" | "break" | "done";
  answers: string; review: number[]; guess: number[];
  section: number; left: number; index: number;
  timeTaken: number; score: number; correct: number; wrong: number; part1: Part | null;
  startedAt: string; finishedAt: string | null; updatedAt: number;
}
export interface Attempt extends CloudAttempt {
  id: string;
  uid: string;
  /** this device only: the questions as they were, so review matches even if the paper changes */
  layout?: Section[];
  marking?: Marking;
  dirty?: boolean;
}

const PREFIX = "medicetamol:pyq:";
const CLOUD_KEYS: (keyof CloudAttempt)[] = [
  "paper", "exam", "version", "attempt", "mode", "state", "answers", "review", "guess", "section", "left", "index",
  "timeTaken", "score", "correct", "wrong", "part1", "startedAt", "finishedAt", "updatedAt",
];

function readAll(): Attempt[] {
  const out: Attempt[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    try { out.push(JSON.parse(localStorage.getItem(key)!) as Attempt); } catch { /* damaged entry */ }
  }
  return out;
}

/** Newest first. */
export function attemptsOf(uid: string, paper?: string): Attempt[] {
  return readAll()
    .filter((a) => a.uid === uid && (!paper || a.paper === paper))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Throws if the device storage is full, so the screen can say so. */
export function writeLocal(a: Attempt) {
  localStorage.setItem(PREFIX + a.id, JSON.stringify(a));
}

export function cloudOf(a: Attempt): CloudAttempt {
  return Object.fromEntries(CLOUD_KEYS.map((k) => [k, a[k]])) as unknown as CloudAttempt;
}

/** Sends one attempt if it has unsent changes. */
export async function pushAttempt(id: string): Promise<void> {
  const raw = localStorage.getItem(PREFIX + id);
  if (!raw) return;
  const a = JSON.parse(raw) as Attempt;
  if (!a.dirty) return;
  await setDoc(doc(db, "users", a.uid, "pyqAttempts", a.id), cloudOf(a));
  const now = localStorage.getItem(PREFIX + id);
  if (!now) return;
  const latest = JSON.parse(now) as Attempt;
  if (latest.updatedAt === a.updatedAt) writeLocal({ ...latest, dirty: false });
}
export const pushInBackground = (id: string) => void pushAttempt(id).catch((err) => console.error("Could not save the attempt online", err));

export async function pushDirtyAttempts(uid: string): Promise<void> {
  for (const a of attemptsOf(uid)) if (a.dirty) await pushAttempt(a.id);
}

/** Folds in attempts made on other devices; the newer copy wins. */
export async function pullAttempts(uid: string): Promise<void> {
  const snap = await getDocs(collection(db, "users", uid, "pyqAttempts"));
  const local = new Map(attemptsOf(uid).map((a) => [a.id, a]));
  snap.forEach((d) => {
    const theirs = d.data() as CloudAttempt;
    const mine = local.get(d.id);
    if (mine && mine.updatedAt >= theirs.updatedAt) return;
    const same = mine && mine.version === theirs.version;
    writeLocal({ ...theirs, id: d.id, uid, ...(same ? { layout: mine.layout, marking: mine.marking } : {}) });
  });
}

/** Sign-out: nothing of this account stays on the device. */
export function clearAttempts() {
  for (const a of readAll()) localStorage.removeItem(PREFIX + a.id);
}
