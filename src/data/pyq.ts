// PYQ papers: paper data from /api/v2, and the pure helpers the four screens share.
import { SUBJECTS, splitQid } from "../constants";
import type { Exam, PYQQuestion } from "../types";
import { getByIds, getJson } from "./loader";
import { peekQuestion } from "./questions";

export type Marking = { correct: number; wrong: number };
export type PaperInfo = {
  id: string; exam: Exam; year: number; session: string | null; version: number; total: number;
  marking: Marking; parts: "one" | "choice" | "two";
  /** no longer published: old attempts still open, new ones can't be started */
  hidden?: boolean;
  sections: { name: string; seconds: number; count: number }[];
};
export type Section = { name: string; seconds: number; ids: string[] };
export type Paper = Omit<PaperInfo, "sections"> & { sections: Section[] };

export const EXAM_ORDER: { id: Exam; name: string }[] = [
  { id: "NEET-PG", name: "NEET PG" }, { id: "INI-CET", name: "INI-CET" },
  { id: "FMGE", name: "FMGE" }, { id: "UPSC-CMS", name: "UPSC CMS" },
];
const LIST_KEY = "medicetamol:pyqPapers";

/** The paper list; the last one seen is used when offline. */
export async function getPapers(): Promise<PaperInfo[]> {
  try {
    const { papers } = await getJson<{ papers: PaperInfo[] }>("papers");
    try { localStorage.setItem(LIST_KEY, JSON.stringify(papers)); } catch { /* storage full */ }
    return papers;
  } catch (err) {
    const saved = localStorage.getItem(LIST_KEY);
    if (saved) return JSON.parse(saved) as PaperInfo[];
    throw err;
  }
}
/** `version` asks for the question order an older attempt was made on. */
export const getPaper = (id: string, version?: number) =>
  getJson<Paper>(`paper?id=${encodeURIComponent(id)}${version ? `&v=${version}` : ""}`);
export const summaryOf = (p: Paper): PaperInfo => ({ ...p, sections: p.sections.map((s) => ({ name: s.name, seconds: s.seconds, count: s.ids.length })) });

export const paperTitle = (p: { exam: string; year: number; session: string | null }) =>
  `${EXAM_ORDER.find((e) => e.id === p.exam)?.name ?? p.exam} ${p.year}${p.session ? ` · ${p.session}` : ""}`;

/** Latest first: year, then Nov / Dec before May / Jun, then Paper 1 before Paper 2. */
export function comparePapers(a: PaperInfo, b: PaperInfo): number {
  const rank = (s: string | null) => (s === "Nov" || s === "Dec" ? 2 : s === "Paper 2" ? 0 : 1);
  return b.year - a.year || rank(b.session) - rank(a.session);
}

export function duration(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}h ` : ""}${m}m${s % 60 ? ` ${s % 60}s` : ""}`;
}
export const formatMarks = (n: number) => String(Math.round(n * 100) / 100);

export const subjectOfId = (id: string) => SUBJECTS.find((s) => s.code === splitQid(id)?.code);

/** Placeholders built from the ids alone, so a position is never dropped or shifted. */
export function stubsFor(ids: string[], exam: Exam): PYQQuestion[] {
  return ids.map((id) => peekQuestion(id) ?? {
    id, exam, year: 0, subjectId: subjectOfId(id)?.id ?? "", topicId: "",
    question: "", options: [], answer: -1, stub: true,
  });
}

/** The current answer key for these ids (downloads any question not seen yet). Throws if one is missing. */
export async function answerKey(ids: string[]): Promise<Map<string, number>> {
  const missing = ids.filter((id) => !peekQuestion(id));
  if (missing.length) await getByIds(missing);
  return new Map(ids.map((id) => {
    const q = peekQuestion(id);
    if (!q) throw new Error(`Question ${id} could not be loaded`);
    return [id, q.answer];
  }));
}

/** Marks positions [from, to). `answers` has one character per question: "0"-"3" or "s". */
export function grade(ids: string[], answers: string, key: Map<string, number>, marking: Marking, from: number, to: number) {
  let correct = 0, wrong = 0;
  for (let i = from; i < to; i++) {
    if (answers[i] === "s") continue;
    if (Number(answers[i]) === key.get(ids[i])) correct++;
    else wrong++;
  }
  return { correct, wrong, score: Math.round((correct * marking.correct + wrong * marking.wrong) * 100) / 100 };
}
