import { ChevronLeft, Play, Trash2 } from "lucide-react";
import { Link, useNavigate, useParams } from 'react-router-dom';
import { EXAMS, getSubject, splitQid } from "../constants";
import { getList } from "../data/loader";
import { toStubs } from "../data/useLazyPool";
import { useManifest } from "../data/manifestStore";
import EmptyState from "../components/EmptyState";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getAllAnswers, getAllBookmarks } from "../lib/db";
import type { PYQQuestion, QuestionAnswer } from "../types";
import { friendly } from "../lib/messages";

type SubjectManifest = { total: number; topics: Record<string, number> };
type Manifest = Record<string, Record<string, SubjectManifest>>;

export default function Subject() {
  const { exam, subjectId } = useParams();
  const navigate = useNavigate();
  const subject = getSubject(subjectId ?? "");
  const examId = exam as "NEET-PG" | "INI-CET" | "FMGE";

  const manifestCounts = useManifest() as Manifest;
  const manifestEntry = manifestCounts[examId]?.[subjectId ?? ""];

  // Serial order — no shuffle
  const [questions, setQuestions] = useState<PYQQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const shownRef = useRef("");

  useEffect(() => {
    let cancelled = false;
    // a retry keeps the page as it is; only a new subject starts from blank
    const key = `${examId}/${subjectId}`;
    if (shownRef.current !== key) {
      shownRef.current = key;
      setLoading(true);
      setFailed(false);
    }
    getList(examId, subjectId ?? "").then((list) => {
      if (cancelled) return;
      setQuestions(toStubs(list, examId, subjectId ?? ""));
      setFailed(false);
      setLoading(false);
    }).catch(() => {
      if (cancelled) return;
      setQuestions([]);
      setFailed(true);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [examId, subjectId, reload]);

  // load by itself when the internet returns
  useEffect(() => {
    if (!failed) return;
    const again = () => setReload((n) => n + 1);
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [failed]);

  const [selectedTopic, setSelectedTopic] = useState<string>("all");

  // Progress stats for this subject
  const [attemptedIds, setAttemptedIds] = useState<Set<string>>(new Set());
  const [subjectAnswers, setSubjectAnswers] = useState<QuestionAnswer[]>([]);
  const [correctCount, setCorrectCount] = useState(0);
  const [bookmarkCount, setBookmarkCount] = useState(0);
  const [progressLoaded, setProgressLoaded] = useState(false);

  useEffect(() => {
    // Wait for the questions: computing against an empty list would report "nothing solved"
    // before the real data arrives, and the section would then pop in and shift the page.
    if (loading) {
      setProgressLoaded(false);
      return;
    }
    let cancelled = false;
    const subjectQids = new Set(questions.map((q) => q.id));
    Promise.all([getAllAnswers(), getAllBookmarks()]).then(([allAnswers, allBookmarks]) => {
      if (cancelled) return;
      // without the question list (offline), the id itself tells the exam and subject
      const mine = (qid: string) => {
        if (!failed) return subjectQids.has(qid);
        const id = splitQid(qid);
        return id?.exam === examId && id.code === subject?.code;
      };
      const subjectAnswers = allAnswers.filter((a) => mine(a.qid));
      const attempted = new Set(subjectAnswers.map((a) => a.qid));
      const correct = subjectAnswers.filter((a) => a.incorrect === undefined).length;
      const bookmarks = allBookmarks.filter((b) => mine(b.qid)).length;
      setAttemptedIds(attempted);
      setSubjectAnswers(subjectAnswers);
      setCorrectCount(correct);
      setBookmarkCount(bookmarks);
      setProgressLoaded(true);
    });
    return () => { cancelled = true; };
  }, [questions, loading, failed, examId, subject?.code]);

  if (!subject) return null;

  // Topic pills: use loaded question data once available, otherwise fall back to the
  // manifest's topic counts + subject.topics names so pills render instantly on mount.
  const topics: Array<[string, string]> = questions.length > 0
    ? Array.from(
        new Map(questions.map((q): [string, string] => [q.topicId, q.topicName ?? q.topicId])).entries()
      )
    : Object.keys(manifestEntry?.topics ?? {}).map((code): [string, string] => [
        code,
        subject.topics.find((t) => t.id === code)?.name ?? code
      ]);

  const filtered = selectedTopic === "all"
    ? questions
    : questions.filter((q) => q.topicId === selectedTopic);

  // Overall subject progress — manifest total is available instantly; question-derived
  // total (once loaded) is used as the source of truth once available for consistency.
  const totalCount = questions.length > 0 ? questions.length : (manifestEntry?.total ?? 0);
  // "N questions selected": manifest counts until the questions load, so it never flashes 0.
  const selectedCount = questions.length > 0
    ? filtered.length
    : selectedTopic === "all"
      ? totalCount
      : (manifestEntry?.topics?.[selectedTopic] ?? 0);
  const attemptedCount = attemptedIds.size;
  const solvedPct = totalCount > 0 ? Math.min(100, Math.round((attemptedCount / totalCount) * 100)) : 0;
  const accuracyPct = attemptedCount > 0 ? Math.round((correctCount / attemptedCount) * 100) : 0;

  // Per-topic counts — from loaded questions once available, else manifest counts
  const topicStats = useMemo(() => {
    const map = new Map<string, { total: number; attempted: number }>();
    if (questions.length > 0) {
      for (const q of questions) {
        const existing = map.get(q.topicId) ?? { total: 0, attempted: 0 };
        existing.total += 1;
        if (attemptedIds.has(q.id)) existing.attempted += 1;
        map.set(q.topicId, existing);
      }
    } else if (manifestEntry) {
      for (const [code, count] of Object.entries(manifestEntry.topics)) {
        map.set(code, { total: count, attempted: 0 });
      }
    }
    return map;
  }, [questions, attemptedIds, manifestEntry]);

  // Donut SVG values
  const radius = 28;
  const circumference = 2 * Math.PI * radius;
  const solvedArc = (solvedPct / 100) * circumference;

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <Link
        to={`/pyqs/${exam}`}
        className="mb-6 inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-slate-200"
      >
        <ChevronLeft size={16} /> {EXAMS.find((e) => e.id === examId)?.name}
      </Link>

      {/* Header with inline progress bar */}
      <div className="mb-6">
        <h1 className="text-3xl font-bold tracking-tight">{subject.name}</h1>
        <div
          className="mt-2 overflow-hidden rounded-full"
          style={{
            background: `linear-gradient(to right, rgb(var(--accent) / 0.4) ${solvedPct}%, rgb(var(--accent) / 0.06) ${solvedPct}%)`,
            border: "1px solid rgb(var(--accent) / 0.3)",
          }}
        >
          <p className="px-3 py-1.5 text-xs text-slate-300">
            {totalCount} PYQ{totalCount === 1 ? "" : "s"}
            {attemptedCount > 0 && (
              <span className="ml-1.5">· {solvedPct}% Solved</span>
            )}
          </p>
        </div>
      </div>

      {!failed && !loading && questions.length === 0 ? (
        <EmptyState subject={subject.name} />
      ) : (
        <>
          {/* Topic filter */}
          <div className="rounded-3xl border border-slate-800 bg-slate-900/40 p-4">
            <div className="flex flex-wrap gap-2">
              {/* All topics pill */}
              <button
                onClick={() => setSelectedTopic("all")}
                className="relative overflow-hidden rounded-xl px-3 py-2 text-xs font-semibold"
                style={
                  selectedTopic === "all"
                    ? { background: "rgb(var(--accent))", color: "rgb(var(--accent-ink))", border: "1px solid transparent" }
                    : { background: "rgb(var(--slate-400) / 0.06)", color: "rgb(var(--slate-300))", border: "1px solid rgb(var(--slate-400) / 0.1)" }
                }
              >
                All topics
              </button>

              {topics.map(([id, name]) => {
                const stats = topicStats.get(id) ?? { total: 0, attempted: 0 };
                const topicPct = stats.total > 0
                  ? Math.round((stats.attempted / stats.total) * 100)
                  : 0;
                const isActive = selectedTopic === id;

                return (
                  <button
                    key={id}
                    onClick={() => setSelectedTopic(id)}
                    className="relative overflow-hidden rounded-xl px-3 py-2 text-xs font-semibold"
                    style={
                      isActive
                        ? { background: "rgb(var(--accent))", color: "rgb(var(--accent-ink))", border: "1px solid transparent" }
                        : {
                            background: `linear-gradient(to right, rgb(var(--accent) / 0.22) ${topicPct}%, rgb(var(--slate-400) / 0.04) ${topicPct}%)`,
                            border: "1px solid rgb(var(--slate-400) / 0.2)",
                            color: "rgb(var(--slate-300))",
                          }
                    }
                  >
                    {name}
                    <span
                      className={`ml-1.5 rounded px-1 text-[10px] font-normal ${
                        isActive ? "opacity-70" : "text-slate-500"
                      }`}
                    >
                      {stats.total}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Start bar; offline it says so instead */}
          {failed ? (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-slate-800 px-4 py-3">
              <span className="text-sm text-slate-300">{friendly()}</span>
              <button type="button" onClick={() => setReload((n) => n + 1)} className="shrink-0 rounded-xl border border-slate-700 px-4 py-2.5 text-xs font-bold text-slate-200">
                Try again
              </button>
            </div>
          ) : (
            <div className="mt-4 flex items-center justify-between rounded-2xl bg-accent-soft px-4 py-3">
              <span className="text-sm text-slate-300">
                {selectedCount} Question{selectedCount === 1 ? "" : "s"} Selected
              </span>
              {filtered.length > 0 && filtered.every((q) => attemptedIds.has(q.id)) ? (
                // Every question in this topic already has a stored answer —
                // open the read-only attempted-state view instead of a live quiz.
                <button
                  type="button"
                  onClick={() => {
                    const answerByQid = new Map(subjectAnswers.map((a) => [a.qid, a]));
                    const ids = filtered.map((q) => q.id);
                    const selections = filtered.map((q) => {
                      const a = answerByQid.get(q.id);
                      if (!a) return null;
                      return a.incorrect === undefined ? q.answer : a.incorrect;
                    });
                    navigate(`/quiz/${exam}/custom?source=custom&readonly=1&ids=${ids.join(",")}`, {
                      state: { answers: selections },
                    });
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-xs font-bold text-accent-ink hover:brightness-110"
                >
                  <Play size={15} /> Start
                </button>
              ) : (
                <Link
                  to={`/quiz/${exam}/${subjectId}?source=direct&topic=${selectedTopic}`}
                  className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-xs font-bold text-accent-ink hover:brightness-110"
                >
                  <Play size={15} /> Start
                </Link>
              )}
            </div>
          )}

          {/* Progress section — always rendered so the page layout never shifts: the
              skeleton is replaced in place by the real numbers once they load (zeros
              when nothing has been solved yet). */}
          <div className="mt-6 border-t border-slate-800/60 pt-5">
            <div className="flex items-center gap-5">
              {/* Donut */}
              <svg width="72" height="72" viewBox="0 0 72 72" className="shrink-0 -rotate-90">
                {/* Track */}
                <circle
                  cx="36" cy="36" r={radius}
                  fill="none"
                  style={{ stroke: "rgb(var(--slate-400) / 0.1)" }}
                  strokeWidth="7"
                />
                {/* Solved arc */}
                {progressLoaded && solvedArc > 0 && (
                  <circle
                    cx="36" cy="36" r={radius}
                    fill="none"
                    style={{ stroke: "rgb(var(--accent-text) / 0.85)" }}
                    strokeWidth="7"
                    strokeDasharray={`${solvedArc} ${circumference}`}
                    strokeLinecap="round"
                  />
                )}
              </svg>

              {/* Text */}
              <div className="min-w-0">
                {progressLoaded ? (
                  <>
                    <p className="text-sm font-semibold text-slate-200">
                      {accuracyPct}% Accuracy
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {attemptedCount} Solved · {Math.max(0, totalCount - attemptedCount)} Remaining · {bookmarkCount} Bookmark{bookmarkCount === 1 ? "" : "s"}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="h-4 w-24 animate-pulse rounded bg-slate-800" />
                    <p className="mt-2 h-3 w-48 animate-pulse rounded bg-slate-800/70" />
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Clear progress link */}
      <div className="mt-10 border-t border-slate-800/60 pt-5 text-center">
        <Link
          to="/progress"
          state={{ scrollToSubjects: true, highlightSubject: subjectId, exam: examId }}
          className="inline-flex items-center gap-1.5 text-xs text-slate-600 underline underline-offset-4 decoration-slate-700 hover:text-slate-400 transition-colors"
        >
          <Trash2 size={12} />
          Clear {subject.name} Progress
        </Link>
      </div>
    </main>
  );
}