// Placeholder questions from the light list, filled in block by block as the user moves.
import { useEffect, useRef, useState } from "react";
import { SUBJECTS } from "../constants";
import type { Exam, PYQQuestion } from "../types";
import { BLOCK, getBlock, type LightQuestion } from "./loader";

export function toStubs(list: LightQuestion[], exam: Exam, subjectId: string): PYQQuestion[] {
  const topics = SUBJECTS.find((s) => s.id === subjectId)?.topics;
  return list.map((q) => ({
    id: q.id, exam, subjectId, year: q.year, topicId: q.topicId,
    topicName: topics?.find((t) => t.id === q.topicId)?.name ?? q.topicId,
    question: "", options: [], answer: -1, stub: true,
  }));
}

/** Loads the block around `index`, and the next one from the 6th question on. */
export function useLazyPool(
  enabled: boolean, exam: Exam, subjectId: string, topic: string | undefined,
  pool: PYQQuestion[], index: number, onLoaded: (list: PYQQuestion[]) => void
) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const loaded = useRef(onLoaded);
  loaded.current = onLoaded;
  const current = pool[index];

  useEffect(() => {
    if (!enabled || !current) return;
    setFailed(false);
    const n = Math.floor(index / BLOCK);
    const load = (b: number) => getBlock(exam, subjectId, b, topic).then((l) => loaded.current(l));
    const next = () => {
      if ((n + 1) * BLOCK < pool.length) load(n + 1).catch(() => {}); // retried on arrival
    };
    if (current.stub) {
      load(n).then(() => { if (n > 0) next(); }).catch(() => setFailed(true)); // far jump: then the next
    } else if (index % BLOCK >= 5) next();
  }, [enabled, exam, subjectId, topic, index, current?.id, attempt]);

  return { failed, retry: () => setAttempt((a) => a + 1) };
}
