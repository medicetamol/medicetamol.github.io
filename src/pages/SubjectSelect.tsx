import { ChevronLeft, History, Sparkles } from "lucide-react";
import { Link, useParams } from 'react-router-dom';
import { SUBJECTS, EXAMS, EXAM_PREFIX } from "../constants";
import { useManifest } from "../data/manifestStore";
import React, { useEffect, useState } from 'react';
import { getAllAnswers } from "../lib/db";
import { prefetchQuestions } from "../data/questions";

type SubjectManifest = { total: number; topics: Record<string, number> };
type Manifest = Record<string, Record<string, SubjectManifest>>;

export default function SubjectSelect() {
  const { exam } = useParams<{ exam: "NEET-PG" | "INI-CET" | "FMGE" }>();
  const examId: "NEET-PG" | "INI-CET" | "FMGE" =
    exam && EXAMS.some((x) => x.id === exam) ? exam : "NEET-PG";
  const currentExam = EXAMS.find((x) => x.id === examId);
  const counts = useManifest() as Manifest;

  const [answeredQids, setAnsweredQids] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    getAllAnswers().then((items) => {
      setAnsweredQids(new Set(items.map((a) => a.qid)));
    })
    // show the ring even if local storage cannot be read
    .finally(() => setLoaded(true));
  }, []);

  const examTotal = Object.values(counts[examId] ?? {}).reduce((sum, s) => sum + s.total, 0);
  let answered = 0;
  for (const qid of answeredQids) {
    if (qid.startsWith(EXAM_PREFIX[examId])) answered++;
  }
  const solved = Math.min(answered, examTotal);
  const ringLength = 2 * Math.PI * 40;

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <Link to="/pyqs" className="mb-6 inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-slate-200">
        <ChevronLeft size={16} /> Exams
      </Link>

      {/* fixed height: the ring and its skeleton take the same space */}
      <div className="mb-5 flex h-24 items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold tracking-tight">{currentExam?.name ?? "PYQs"}</h1>
          <p className="mt-1 truncate text-sm text-slate-400">
            {loaded && examTotal > 0
              ? `${solved.toLocaleString()} solved \u00b7 ${(examTotal - solved).toLocaleString()} to go`
              : "Choose a Subject."}
          </p>
        </div>

        {!loaded ? (
          <div aria-hidden="true" className="h-24 w-24 shrink-0 animate-pulse rounded-full border-8 border-slate-800" />
        ) : (
          <div className="relative h-24 w-24 shrink-0">
            <svg viewBox="0 0 96 96" aria-hidden="true" className="h-full w-full -rotate-90">
              <circle cx="48" cy="48" r="40" fill="none" strokeWidth="8" className="stroke-slate-800" />
              {solved > 0 && (
                <circle
                  cx="48"
                  cy="48"
                  r="40"
                  fill="none"
                  strokeWidth="8"
                  strokeLinecap="round"
                  stroke="rgb(var(--accent-text))"
                  strokeDasharray={`${(solved / examTotal) * ringLength} ${ringLength}`}
                />
              )}
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-xl font-bold tabular-nums leading-none">{examTotal.toLocaleString()}</span>
              <span className="mt-1 text-[10px] text-slate-400">PYQs</span>
            </div>
          </div>
        )}
      </div>

      {/* Create custom module — full-width banner, plus a square shortcut to its history */}
      <div className="mb-4 flex items-stretch gap-3">
        <Link
          to={`/module/${examId}`}
          className="flex flex-1 items-center gap-3 rounded-3xl bg-accent px-5 py-4 text-accent-ink hover:brightness-110"
        >
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent-ink/15">
            <Sparkles size={18} />
          </span>
          <span className="text-sm font-bold">Create Custom Module</span>
        </Link>
        <Link
          to="/modules/history"
          aria-label="Custom module history"
          className="flex w-14 shrink-0 items-center justify-center rounded-3xl border border-slate-800 bg-slate-900/60 hover:border-accent/50"
        >
          <History size={19} className="text-accent-text" />
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {SUBJECTS.map((subject) => {
          const total = counts[examId]?.[subject.id]?.total ?? 0;
          const prefix = `${EXAM_PREFIX[examId]}${subject.code}`;
          let attempted = 0;
          for (const qid of answeredQids) {
            if (qid.startsWith(prefix)) attempted++;
          }
          const pct = total > 0 ? Math.round((attempted / total) * 100) : 0;

          // Same-size donut; only the arc's strength follows progress (dim at 0% → bright at 100%)
          const donutColor = `rgb(var(--accent-text) / ${(0.3 + 0.7 * (pct / 100)).toFixed(2)})`;

          const RADIUS = 15;
          const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
          const dash = (pct / 100) * CIRCUMFERENCE;
          const gap = CIRCUMFERENCE - dash;
          const showDonut = total > 0 && attempted > 0;

          return (
            <Link
              key={subject.id}
              to={`/pyqs/${examId}/${subject.id}`}
              onClick={() => prefetchQuestions(examId, subject.id)}
              className="group relative flex min-h-[100px] flex-col justify-between overflow-hidden rounded-3xl border border-slate-800 bg-slate-900/60 p-3.5 pl-4 transition-colors hover:border-accent/40"
            >
              {showDonut && (
                <div className="absolute right-[5px] top-[5px] h-[42px] w-[42px]">
                  <svg viewBox="0 0 42 42" className="h-full w-full -rotate-90">
                    <circle cx="21" cy="21" r={RADIUS} fill="none" className="stroke-slate-800" strokeWidth="4.5" />
                    <circle
                      cx="21"
                      cy="21"
                      r={RADIUS}
                      fill="none"
                      stroke={donutColor}
                      strokeWidth="4.5"
                      strokeDasharray={`${dash} ${gap}`}
                      strokeLinecap="round"
                    />
                  </svg>
                  <div
                    className="absolute inset-0 flex items-center justify-center text-[8px] font-bold"
                    style={{ color: donutColor }}
                  >
                    {pct}%
                  </div>
                </div>
              )}

              <span className="pr-[50px] text-sm font-semibold leading-5">{subject.name}</span>

              <span className="text-xs text-slate-400">{total} PYQ{total === 1 ? "" : "s"}</span>
            </Link>
          );
        })}
      </div>
    </main>
  );
}