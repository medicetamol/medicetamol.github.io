import type { Exam, PYQExplanation, PYQQuestion } from "../types";
import { SUBJECTS } from "../constants";
import { API_BASE, apiGet, apiGetText } from "../lib/api";

// Questions now come from the medicetamol API (Cloudflare D1) instead of JSON files bundled into the site.
//   whole subject / some topics -> /api/subject   (cached at the edge, so repeat opens cost nothing)
//   a handful of random picks    -> /api/quiz
//   specific ids                 -> /api/questions
//   long explanation             -> /api/long/:id

export type ApiQuestion = {
  id: string;
  exam: string;
  subject: string;
  t: string;
  q: string;
  o: string[];
  a: number | number[];
  y?: number;
  ys?: string;
  c?: string;
  e?: string;
  img?: true | string;
  L?: 1;
};

// ── caches (per page load) ──
const SUBJECT_TTL_MS = 5 * 60 * 1000;
const byId = new Map<string, PYQQuestion>();
const subjectCache = new Map<string, { at: number; list: PYQQuestion[] }>();
const inflight = new Map<string, Promise<PYQQuestion[]>>();
const longCache = new Map<string, string>();

/** Public address of an image stored for a question/explanation (served by the API, from R2 or the old site images). */
function imageUrl(exam: string, subjectId: string, file: string): string {
  return `${API_BASE}/api/img/${exam}/${subjectId}/${file}`;
}

function resolveImage(image: true | string | undefined, exam: string, subjectId: string, id: string): string | undefined {
  if (!image) return undefined;
  if (image === true) return imageUrl(exam, subjectId, `${id}.webp`);
  if (image.startsWith("http")) return image;
  return imageUrl(exam, subjectId, image);
}

/** Base URL for resolving image paths written inside a long explanation (e.g. ../images/PGAN001e.webp). */
export function explanationBaseUrl(exam: string, subjectId: string, questionId: string): string {
  return `${API_BASE}/api/img/${exam}/${subjectId}/explanations/${questionId}.md`;
}

// Some stored text has a typed "\\n" instead of a real line break. LaTeX commands such as \\neq are left alone.
function fixNewlines(text: string): string {
  return text.replace(/\\n(?!(?:u|e|eq|eg|i|ot|otin|abla)(?![a-z]))/g, "\n");
}

export function toQuestion(r: ApiQuestion): PYQQuestion {
  const subject = SUBJECTS.find((s) => s.id === r.subject);
  const topic = subject?.topics.find((t) => t.id === r.t);
  const img = resolveImage(r.img, r.exam, r.subject, r.id);
  const question: PYQQuestion = {
    id: r.id,
    exam: r.exam as Exam,
    year: r.y ?? 0,
    subjectId: r.subject,
    topicId: r.t,
    topicName: topic?.name ?? r.t,
    question: fixNewlines(r.q),
    options: r.o,
    answer: typeof r.a === "number" ? r.a : r.a[0] ?? 0,
    ...(img ? { image: img } : {}),
    ...(r.e ? { explanation: fixNewlines(r.e) } : {}),
    ...(r.L ? { hasLong: true } : {}),
  };
  byId.set(question.id, question);
  return question;
}

function serialOf(id: string): number {
  const m = /(\d+)$/.exec(id);
  return m ? parseInt(m[1], 10) : 0;
}

const subjectKey = (exam: string, subjectId: string, topics?: string[]) =>
  `${exam}|${subjectId}|${topics && topics.length ? [...topics].sort().join(",") : ""}`;

/**
 * All questions of a subject (serial order), or only those of the given topics.
 * Errors resolve to [] (like a missing file used to), after logging a warning.
 */
export async function loadQuestions(exam: Exam, subjectId: string, topics?: string[]): Promise<PYQQuestion[]> {
  const now = Date.now();
  const whole = subjectCache.get(subjectKey(exam, subjectId));
  if (whole && now - whole.at < SUBJECT_TTL_MS) {
    return topics && topics.length ? whole.list.filter((q) => topics.includes(q.topicId)) : whole.list;
  }
  const key = subjectKey(exam, subjectId, topics);
  const cached = subjectCache.get(key);
  if (cached && now - cached.at < SUBJECT_TTL_MS) return cached.list;
  const pending = inflight.get(key);
  if (pending) return pending;

  const qs = new URLSearchParams({ exam, subject: subjectId });
  if (topics && topics.length) qs.set("topic", topics.join(","));
  const p = apiGet<{ questions: ApiQuestion[] }>(`/api/subject?${qs.toString()}`)
    .then((res) => {
      const list = res.questions.map(toQuestion);
      subjectCache.set(key, { at: Date.now(), list });
      return list;
    })
    .catch((err) => {
      console.warn("Could not load questions", err);
      return [] as PYQQuestion[];
    })
    .finally(() => { inflight.delete(key); });
  inflight.set(key, p);
  return p;
}

// Kept so existing call sites keep working. Opening a subject is a single cached request,
// so there is nothing worth warming up in advance (and "select all subjects" must not fire 19 requests).
export function prefetchQuestions(_exam: Exam, _subjectId: string): void {
  /* intentionally empty */
}

/** Specific questions by id, in the order asked. Unknown ids are skipped. */
export async function loadQuestionsByIds(ids: string[]): Promise<PYQQuestion[]> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const missing = unique.filter((id) => !byId.has(id));
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    try {
      const res = await apiGet<{ questions: ApiQuestion[] }>(`/api/questions?ids=${encodeURIComponent(chunk.join(","))}`);
      res.questions.forEach(toQuestion);
    } catch (err) {
      console.warn("Could not load questions", err);
    }
  }
  return ids.map((id) => byId.get(id)).filter((q): q is PYQQuestion => q !== undefined);
}

export async function findQuestion(questionId: string): Promise<PYQQuestion | undefined> {
  if (!questionId) return undefined;
  return (await loadQuestionsByIds([questionId]))[0];
}

/**
 * Random questions across topics. Each selection is "exam:subject" (whole subject) or "exam:subject:topic".
 * The API reads only the rows it returns, so this is the cheapest way to build a quiz.
 */
export async function fetchQuiz(selections: string[], count: number): Promise<PYQQuestion[]> {
  if (selections.length === 0 || count <= 0) return [];
  try {
    const res = await apiGet<{ questions: ApiQuestion[] }>(`/api/quiz?t=${encodeURIComponent(selections.join(","))}&n=${count}`);
    return res.questions.map(toQuestion);
  } catch (err) {
    console.warn("Could not load quiz", err);
    return [];
  }
}

/**
 * Short explanations arrive together with their questions, so this just collects the ones
 * already loaded for the subject (a question is always loaded before its explanation is shown).
 */
export async function loadExplanations(exam: Exam, subjectId: string): Promise<PYQExplanation[]> {
  const out: PYQExplanation[] = [];
  for (const q of byId.values()) {
    if (q.exam === exam && q.subjectId === subjectId && q.explanation) out.push({ id: q.id, e: q.explanation });
  }
  return out;
}

export function hasDetailedExplanation(_exam: Exam, _subjectId: string, questionId: string): boolean {
  return byId.get(questionId)?.hasLong === true;
}

export async function loadDetailedExplanation(_exam: Exam, _subjectId: string, questionId: string): Promise<string | null> {
  const hit = longCache.get(questionId);
  if (hit !== undefined) return hit;
  try {
    const text = await apiGetText(`/api/long/${encodeURIComponent(questionId)}`);
    longCache.set(questionId, text);
    return text;
  } catch {
    return null;
  }
}

/** Sorts by serial number, the order direct practice uses. */
export function sortBySerial(list: PYQQuestion[]): PYQQuestion[] {
  return [...list].sort((a, b) => serialOf(a.id) - serialOf(b.id));
}
