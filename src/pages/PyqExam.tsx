import { Bookmark, ChevronLeft, ChevronRight, ClipboardCheck, Flag, HelpCircle, LayoutGrid, Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useHeaderAction } from "../components/Layout";
import QuestionCard from "../components/QuestionCard";
import QuestionNavigator, { type NavStatus } from "../components/QuestionNavigator";
import { answerKey, getPaper, grade, stubsFor } from "../data/pyq";
import { blockByIds, useLazyPool } from "../data/useLazyPool";
import { useAuth } from "../lib/AuthContext";
import { isBookmarked, recordDailyActivityBatch, toggleBookmark } from "../lib/db";
import { attemptsOf, pushInBackground, writeLocal, type Attempt } from "../lib/pyqStore";
import type { PYQQuestion } from "../types";

const SWIPE = 60;
const center = "mx-auto max-w-md px-4 py-16 text-center";
const primary = "mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink";
const CHANGED = "This paper has changed, so this attempt can’t be resumed.";

/** Finds the running attempt (fetching its questions if it was started on another device). */
export default function PyqExam() {
  const { paperId = "" } = useParams();
  const { user, loading } = useAuth();
  const [attempt, setAttempt] = useState<Attempt | null | undefined>(undefined);
  const [problem, setProblem] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const found = attemptsOf(user.uid, paperId)[0];
    if (!found || found.state !== "active") { setAttempt(null); return; }
    if (found.layout && found.marking) { setAttempt(found); return; }
    setProblem("");
    getPaper(paperId, found.version).then((p) => {
      if (cancelled) return;
      if (p.total !== found.answers.length) { setProblem(CHANGED); return; }
      const full = { ...found, layout: p.sections, marking: p.marking, version: p.version };
      writeLocal(full);
      setAttempt(full);
    }).catch(() => { if (!cancelled) setProblem("Couldn’t load the paper. Check your connection."); });
    return () => { cancelled = true; };
  }, [user?.uid, paperId, retry]);

  if (!loading && !user) return <Navigate to={`/pyq-papers/${paperId}`} replace />;
  if (attempt === null) return <Navigate to={`/pyq-papers/${paperId}`} replace />;
  if (problem) {
    const changed = problem === CHANGED;
    // otherwise an attempt that can't be resumed would block a new one for ever
    const close = () => {
      const found = attemptsOf(user!.uid, paperId)[0];
      writeLocal({ ...found, state: "done", left: 0, finishedAt: new Date().toISOString(), updatedAt: Date.now(), dirty: true });
      pushInBackground(found.id);
      setAttempt(null);
    };
    return (
      <main className={center}>
        <p className="text-sm text-slate-300">{problem}</p>
        <button type="button" className={primary} onClick={changed ? close : () => setRetry((n) => n + 1)}>{changed ? "Close this attempt" : "Retry"}</button>
      </main>
    );
  }
  if (!attempt) return <main aria-busy="true" className="mx-auto mt-10 h-60 max-w-2xl animate-pulse rounded-2xl bg-slate-900/60" />;
  return <Exam key={attempt.id} initial={attempt} />;
}

function Exam({ initial }: { initial: Attempt }) {
  const navigate = useNavigate();
  const layout = initial.layout!;
  const sectional = layout.length > 1;
  const starts = layout.map((_, i) => layout.slice(0, i).reduce((n, s) => n + s.ids.length, 0));
  const ids = layout.flatMap((s) => s.ids);
  /** first section of part 2 */
  const half = initial.mode === "parts" ? layout.length / 2 : layout.length;

  const attempt = useRef<Attempt>({ ...initial });
  const [, setTick] = useState(0);
  const render = () => setTick((n) => n + 1);
  const [pool, setPool] = useState<PYQQuestion[]>(() => stubsFor(ids, initial.exam));
  const [paused, setPaused] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [bookmarked, setBookmarked] = useState(false);
  const [notice, setNotice] = useState("");
  const [storageFailed, setStorageFailed] = useState(false);
  const visited = useRef(new Set<number>());
  const submittingRef = useRef(false);
  const doneRef = useRef(false);

  const a = attempt.current;
  const start = starts[a.section];
  const end = start + layout[a.section].ids.length;
  const index = Math.min(Math.max(a.index, start), end - 1);
  visited.current.add(index);
  const question = pool[index];

  const save = useCallback((patch: Partial<Attempt>) => {
    if (doneRef.current) return;
    attempt.current = { ...attempt.current, ...patch, updatedAt: Date.now(), dirty: true };
    try { writeLocal(attempt.current); } catch { setStorageFailed(true); }
    render();
  }, []);

  const lazy = useLazyPool(true, pool, index, (n) => blockByIds(pool, n), (list) => {
    const byId = new Map(list.map((q) => [q.id, q]));
    setPool((prev) => prev.some((q) => q.stub && byId.has(q.id)) ? prev.map((q) => byId.get(q.id) ?? q) : prev);
  }, initial.id);

  // no time passes while a question is loading or has failed
  const running = !paused && !submitting && !submitFailed && !question.stub && !lazy.failed;

  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      // a frozen tab must not be charged for the time it was away
      const passed = Math.min((now - last) / 1000, 1.5);
      last = now;
      if (document.hidden) return;
      const cur = attempt.current;
      const used = Math.min(passed, cur.left);
      save({ left: cur.left - used, timeTaken: cur.timeTaken + used });
    }, 500);
    return () => window.clearInterval(timer);
  }, [running, save]);

  // leaving pauses; one copy goes online if anything changed
  useEffect(() => {
    const leave = () => { setPaused(true); pushInBackground(attempt.current.id); };
    const onVisibility = () => { if (document.hidden) leave(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", leave);
      pushInBackground(attempt.current.id);
    };
  }, []);

  useEffect(() => {
    setBookmarked(false);
    isBookmarked(ids[index]).then(setBookmarked).catch(() => {});
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [index]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 2500);
    return () => window.clearTimeout(t);
  }, [notice]);

  /** Scores the part just finished (or the whole paper) and locks it. */
  async function submit() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitFailed(false);
    setConfirm(false);
    setNavOpen(false);
    try {
      const cur = attempt.current;
      const firstHalf = cur.section < half && half < layout.length;
      const to = firstHalf ? starts[half] : ids.length;
      const from = cur.part1 ? starts[half] : 0;
      const key = await answerKey(ids.slice(0, to).filter((_, i) => cur.answers[i] !== "s"));
      const thisPart = grade(ids, cur.answers, key, cur.marking!, from, to);
      const total = grade(ids, cur.answers, key, cur.marking!, 0, to);
      save({
        ...total,
        ...(firstHalf
          ? { state: "break" as const, part1: { ...total, timeTaken: cur.timeTaken }, section: half, left: layout[half].seconds, index: starts[half] }
          : { state: "done" as const, left: 0, finishedAt: new Date().toISOString() }),
      });
      doneRef.current = true;
      pushInBackground(cur.id);
      await recordDailyActivityBatch(thisPart.correct, thisPart.correct + thisPart.wrong).catch((err) => console.error("Could not record activity", err));
      navigate(`/pyq-papers/${cur.paper}/result`, { replace: true });
    } catch (err) {
      console.error("Submit failed", err);
      submittingRef.current = false;
      setSubmitting(false);
      setSubmitFailed(true);
    }
  }

  // time over: next section, or submit after the last one of this part
  useEffect(() => {
    if (a.left > 0 || submitting || submitFailed || doneRef.current) return;
    const next = a.section + 1;
    if (next === layout.length || next === half) { void submit(); return; }
    setNavOpen(false);
    setNotice(`Time over. Section ${layout[next].name} has started.`);
    save({ section: next, left: layout[next].seconds, index: starts[next] });
  }, [a.left <= 0, a.section, submitting, submitFailed]);

  const goTo = (i: number) => {
    setNavOpen(false);
    if (i >= start && i < end && i !== index) save({ index: i });
  };
  const select = (choice: number) => {
    const chars = attempt.current.answers.split("");
    chars[index] = chars[index] === String(choice) ? "s" : String(choice);
    save({ answers: chars.join("") });
  };
  const toggleTag = (field: "review" | "guess") => {
    const list = attempt.current[field];
    const position = index + 1;
    save({ [field]: list.includes(position) ? list.filter((p) => p !== position) : [...list, position].sort((x, y) => x - y) });
  };
  const bookmark = async () => setBookmarked((await toggleBookmark(question.id)).bookmarked);

  const touch = useRef<{ x: number; y: number } | null>(null);
  const swipeStart = (e: React.TouchEvent) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; };
  const swipeEnd = (e: React.TouchEvent) => {
    const from = touch.current;
    touch.current = null;
    if (!from) return;
    const dx = e.changedTouches[0].clientX - from.x, dy = e.changedTouches[0].clientY - from.y;
    if (Math.abs(dx) >= SWIPE && Math.abs(dx) > Math.abs(dy)) goTo(index + (dx < 0 ? 1 : -1));
  };

  useHeaderAction(
    <button type="button" onClick={() => setNavOpen(true)} className="rounded-lg p-2 text-slate-300 hover:bg-slate-900" aria-label="Question navigator">
      <LayoutGrid size={20} strokeWidth={1.8} />
    </button>,
    []
  );

  const statuses: NavStatus[] = layout[a.section].ids.map((_, k) => {
    const i = start + k;
    const answered = a.answers[i] !== "s", review = a.review.includes(i + 1);
    if (answered && review) return "answered-review";
    if (review) return "review";
    if (answered) return "answered";
    return visited.current.has(i) ? "not-answered" : "not-visited";
  });
  const guessed = new Set(a.guess.map((p) => p - 1 - start).filter((i) => i >= 0 && i < end - start));
  const unanswered = [...a.answers].filter((c) => c === "s").length;
  const marked = a.review.includes(index + 1), guessing = a.guess.includes(index + 1);
  const left = Math.ceil(a.left);
  const clock = `${left >= 3600 ? `${Math.floor(left / 3600)}:` : ""}${String(Math.floor((left % 3600) / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
  const danger = left <= 60;
  const button = "rounded-xl border border-slate-700 bg-slate-800 px-4 py-3.5 text-sm font-semibold text-slate-200 disabled:opacity-40";

  if (submitting) return <main className={center} aria-busy="true"><p className="text-sm text-slate-300">Submitting…</p></main>;
  if (submitFailed) return <main className={center}><p className="text-sm text-slate-300">Couldn’t submit. Your answers are saved on this device.</p><button type="button" className={primary} onClick={() => void submit()}>Retry</button></main>;

  return (
    <main className="relative mx-auto w-full max-w-4xl px-1 pb-24 sm:px-2">
      <div className="sticky top-14 z-30 -mx-1 bg-page-deep/95 px-1 pb-1 pt-[0.5px] backdrop-blur">
        <div className="h-1 overflow-hidden rounded-full bg-slate-900">
          <div className={`h-full ${danger ? "bg-red-500" : "bg-accent"}`} style={{ width: `${(a.left / layout[a.section].seconds) * 100}%` }} />
        </div>
      </div>
      <div className="mb-2 mt-1 flex items-center justify-between gap-2 px-1">
        <button type="button" onClick={() => navigate("/pyq-papers")} className="inline-flex min-h-10 items-center gap-1 text-xs font-medium text-slate-400" aria-label="Save and leave">
          <ChevronLeft size={14} />
          {sectional ? `Section ${layout[a.section].name} · ` : ""}{index + 1}/{ids.length}
        </button>
        <div className="flex items-center gap-2">
          <div className={`inline-flex items-center overflow-hidden rounded-lg border ${danger ? "border-red-900/70 bg-red-950/30 text-red-400" : "border-slate-800 text-slate-400"}`}>
            <button type="button" onClick={() => { setPaused((v) => !v); pushInBackground(a.id); }} className="flex min-h-10 items-center px-2.5 py-2" aria-label={paused ? "Resume timer" : "Pause timer"}>
              {paused ? <Play size={13} /> : <Pause size={13} />}
            </button>
            <span className="border-l border-slate-800 px-2.5 py-2 text-xs font-medium">{clock}</span>
          </div>
          <button type="button" onClick={bookmark} disabled={question.stub} className="rounded-lg p-2 text-slate-400" aria-label={bookmarked ? "Remove bookmark" : "Bookmark"}>
            <Bookmark size={21} strokeWidth={1.8} fill={bookmarked ? "currentColor" : "none"} />
          </button>
        </div>
      </div>
      {storageFailed && <p className="mb-2 px-1 text-xs text-red-400">This device’s storage is full, so progress is not being saved.</p>}

      {lazy.failed ? (
        <div className={center}>
          <p className="text-sm text-slate-300">Couldn’t load this question. The timer is stopped.</p>
          <button type="button" className={primary} onClick={lazy.retry}>Retry</button>
        </div>
      ) : question.stub ? (
        <div aria-busy="true" aria-label="Loading question" className="h-72 animate-pulse rounded-xl bg-slate-900/70" />
      ) : paused ? (
        <div className={center}>
          <p className="text-sm text-slate-300">Paused. Your progress is saved.</p>
          <button type="button" className={primary} onClick={() => setPaused(false)}>Resume</button>
        </div>
      ) : (
        <div onTouchStart={swipeStart} onTouchEnd={swipeEnd}>
          <QuestionCard key={question.id} question={question} selected={a.answers[index] === "s" ? null : Number(a.answers[index])}
            submitted={false} bookmarked={bookmarked} onSelect={select} onBookmark={bookmark} onShareFeedback={setNotice} />
          <button type="button" onClick={() => toggleTag("guess")} aria-pressed={guessing} className="mt-2 flex w-full items-center gap-2.5 rounded-lg text-left">
            <span className={`grid h-7 w-9 shrink-0 place-items-center ${guessing ? "text-amber-300" : "text-slate-500"}`}><HelpCircle size={22} /></span>
            <span className={`text-sm ${guessing ? "text-amber-300" : "text-slate-400"}`}>Guessing Answer</span>
          </button>
          {sectional && index === end - 1 && (
            <p className="mt-3 px-1 text-center text-xs text-slate-500">Last question of this section. It ends when the timer runs out.</p>
          )}
        </div>
      )}

      <div aria-live="polite" className={`pointer-events-none fixed bottom-[5.25rem] left-1/2 z-40 w-max max-w-[90vw] -translate-x-1/2 rounded-lg border border-slate-700 bg-slate-900/95 px-3 py-2 text-xs text-slate-200 ${notice ? "opacity-100" : "opacity-0"}`}>
        {notice}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-900 bg-page-deep/95 px-1.5 py-2 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-stretch gap-2">
          <button type="button" onClick={() => toggleTag("review")} aria-pressed={marked} aria-label={marked ? "Unmark for review" : "Mark for review"}
            className={`w-12 shrink-0 rounded-xl border px-2 ${marked ? "border-violet-600 bg-violet-900/40 text-violet-300" : "border-slate-700 bg-slate-800 text-slate-400"}`}>
            <Flag className="mx-auto" size={20} strokeWidth={1.8} fill={marked ? "currentColor" : "none"} />
          </button>
          <button type="button" onClick={() => goTo(index - 1)} disabled={index === start || paused} className={`flex-1 ${button}`} aria-label="Previous question">
            <span className="flex items-center justify-center gap-2"><ChevronLeft size={18} />PREV</span>
          </button>
          {!sectional && index === end - 1 ? (
            <button type="button" onClick={() => setConfirm(true)} disabled={paused} className={`flex-1 ${button}`}>
              <span className="flex items-center justify-center gap-2"><ClipboardCheck size={20} />SUBMIT</span>
            </button>
          ) : (
            <button type="button" onClick={() => goTo(index + 1)} disabled={index === end - 1 || paused} className={`flex-1 ${button}`} aria-label="Next question">
              <span className="flex items-center justify-center gap-2">NEXT<ChevronRight size={18} /></span>
            </button>
          )}
        </div>
      </div>

      <QuestionNavigator open={navOpen} onClose={() => setNavOpen(false)} total={end - start} offset={start} currentIndex={index - start}
        statuses={statuses} guessedIndices={guessed} onJump={(k) => goTo(start + k)}
        onFinalSubmit={sectional ? undefined : () => { setNavOpen(false); setConfirm(true); }} finalSubmitLabel="FINAL SUBMIT" />

      {confirm && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-6">
            <h2 className="text-center text-lg font-semibold">Submit the paper?</h2>
            {unanswered > 0 && <p className="mt-2 text-center text-sm text-slate-400">You have {unanswered} question{unanswered === 1 ? "" : "s"} left</p>}
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button type="button" className={button} onClick={() => void submit()}>Yes</button>
              <button type="button" className={button} onClick={() => setConfirm(false)}>Go Back</button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
