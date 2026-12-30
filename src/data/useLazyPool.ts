// Placeholder questions from the light list, filled in block by block as the user moves.
import { useEffect, useRef, useState } from "react";
import { SUBJECTS } from "../constants";
import type { Exam, PYQQuestion } from "../types";
import { BLOCK, getByIds, getMeta, type LightQuestion } from "./loader";
import { peekQuestion } from "./questions";

export function toStubs(list: LightQuestion[], exam: Exam, subjectId: string): PYQQuestion[] {
  const topics = SUBJECTS.find((s) => s.id === subjectId)?.topics;
  return list.map((q) => ({
    id: q.id, exam, subjectId, year: q.year, topicId: q.topicId,
    topicName: topics?.find((t) => t.id === q.topicId)?.name ?? q.topicId,
    question: "", options: [], answer: -1, stub: true,
  }));
}

/** Placeholders for ids from any subject, in the order given. Deleted ids are left out. */
export async function stubsForIds(ids: string[]): Promise<PYQQuestion[]> {
  const meta = new Map((await getMeta(ids)).map((m) => [m.id, m]));
  return ids.flatMap((id) => {
    const m = meta.get(id);
    return m ? [peekQuestion(id) ?? toStubs([m], m.exam as Exam, m.subjectId)[0]] : [];
  });
}

/** Downloads the placeholders that already have a picked answer, so they can be marked right or wrong. */
export async function hydrate(pool: PYQQuestion[], answers: (number | null | undefined)[]): Promise<PYQQuestion[]> {
  const need = pool.filter((q, i) => q.stub && answers[i] != null && answers[i] !== -1).map((q) => q.id);
  if (!need.length) return pool;
  const got = new Map((await getByIds(need)).map((q) => [q.id, q]));
  return pool.map((q) => got.get(q.id) ?? q);
}

/** Loads the block of 10 around `index`, and the next one from the 6th question on. */
export function useLazyPool(
  enabled: boolean, pool: PYQQuestion[], index: number,
  loadBlock: (n: number) => Promise<PYQQuestion[]>,
  onLoaded: (list: PYQQuestion[]) => void, key = ""
) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const fns = useRef({ loadBlock, onLoaded });
  fns.current = { loadBlock, onLoaded };
  const current = pool[index];

  useEffect(() => {
    if (!enabled || !current) return;
    setFailed(false);
    const n = Math.floor(index / BLOCK);
    const load = (b: number) => fns.current.loadBlock(b).then((l) => { fns.current.onLoaded(l); return l; });
    const next = () => {
      if ((n + 1) * BLOCK < pool.length) load(n + 1).catch(() => {}); // retried on arrival
    };
    if (current.stub) {
      load(n).then((l) => {
        if (!l.some((q) => q.id === current.id)) setFailed(true); // never skip it silently
        else if (n > 0) next();
      }).catch(() => setFailed(true));
    } else if (index % BLOCK >= 5) next();
  }, [enabled, key, index, current?.id, attempt]);

  return { failed, retry: () => setAttempt((a) => a + 1) };
}

/** Block n of a list whose order is its own (custom module, bookmarks). */
export const blockByIds = (pool: PYQQuestion[], n: number) =>
  getByIds(pool.slice(n * BLOCK, (n + 1) * BLOCK).map((q) => q.id));
