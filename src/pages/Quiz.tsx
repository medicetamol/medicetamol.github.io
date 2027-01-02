import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  CornerRightUp,
  Flag,
  HelpCircle,
  LayoutGrid,
  Pause,
  Play,
  Sparkles,
} from "lucide-react";
import QuestionNavigator, { type NavStatus } from "../components/QuestionNavigator";
import ReadOnlyNavigator, { type ReadOnlyQuestionMeta, type ReadOnlyStatus } from "../components/ReadOnlyNavigator";
import type { StatusFilter } from "../types";
import { useHeaderAction } from "../components/Layout";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { getManifest } from "../data/manifestStore";
import {
  fetchQuiz,
  explanationBaseUrl,
  hasDetailedExplanation,
  loadDetailedExplanation,
  loadExplanations,
} from "../data/questions";
import {
  getQuestionAnswer,
  getAllAnswers,
  isBookmarked,
  recordDailyActivity,
  recordDailyActivityBatch,
  recordDirectAnswer,
  saveCustomModuleHistory,
  getCustomModuleHistoryEntry,
  toggleBookmark,
  RESUME_WINDOW_MS,
  getDailyActivity,
  computeStreak,
} from "../lib/db";
import { useAuth } from "../lib/AuthContext";
import { syncAfterModuleFinish } from "../lib/syncEngine";
import { getBlock, getByIds, getList } from "../data/loader";
import { toStubs, stubsForIds, hydrate, blockByIds, useLazyPool } from "../data/useLazyPool";
import { peekQuestion } from "../data/questions";
import { checkDqbMilestone, checkStreakMilestone } from "../lib/authPrompt";
import AuthPromptModal from "../components/AuthPromptModal";
import { readModuleDraft, writeModuleDraft, clearModuleDraft } from "../lib/moduleDraft";
import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import QuestionCard from "../components/QuestionCard";
import AskAiSheet from "../components/AskAiSheet";
import MarkdownContent from "../components/MarkdownContent";
import { buildShareCardFile } from "../lib/shareCard";
import type { Exam, PYQQuestion, QuizAnswer } from "../types";
import { SUBJECTS } from "../constants";
import { isStandalone } from "../lib/pwa";
import { friendly } from "../lib/messages";

// ─── helpers ────────────────────────────────────────────────────────────────

function shuffle<T>(items: T[]): T[] {
  return [...items].sort(() => Math.random() - 0.5);
}

const SECONDS_PER_QUESTION = 60;
const LAST_TEN_SECONDS = 10;

// ─── Quiz mode derivation ────────────────────────────────────────────────────
// source=custom  → custom module (ids param present)
// source=direct  → normal PYQ drill (default)
// mode=quiz      → exam mode (global timer, no per-Q submit, no live marking)
// mode=guide     → guide mode (per-question timer, submit, explanation live)  ← default for custom
// For direct PYQ sessions mode is always "guide" behaviour (with submit).

// ─── Fullscreen helpers ──────────────────────────────────────────────────────

// History entries kept "in reserve" under a custom-module quiz so Back can be intercepted
// (Back then lands on one of these, fires popstate, and the page reacts instead of leaving).
const TRAP_RESERVE = 3;
type TrapState = { mediCetamolQuiz?: boolean; depth?: number } | null;

function requestFS() {
  if (isStandalone()) return; // installed app: no forced fullscreen
  const el = document.documentElement;
  if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
}
function exitFS() {
  if (document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }
}
function isFullscreen() {
  return Boolean(document.fullscreenElement);
}

// ─── Modal helper ────────────────────────────────────────────────────────────

function Modal({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
        {children}
      </div>
    </div>
  );
}

// ─── Main component ──────────────────────────────────────────────────────────

export default function Quiz() {
  const { exam, subjectId, questionId } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();

  // Derive session identity
  const [targetQuestion, setTargetQuestion] = useState<PYQQuestion | undefined>(undefined);
  const [targetReady, setTargetReady] = useState(!questionId);
  const [targetError, setTargetError] = useState("");
  const [targetAttempt, setTargetAttempt] = useState(0);

  useEffect(() => {
    if (!questionId) {
      setTargetQuestion(undefined);
      setTargetReady(true);
      return;
    }
    let cancelled = false;
    setTargetReady(false);
    setTargetError("");
    // getByIds throws when the download fails, so that never reads as "no such question"
    (async () => peekQuestion(questionId) ?? (await getByIds([questionId]))[0])()
      .then((result) => {
        if (cancelled) return;
        setTargetQuestion(result);
        setTargetReady(true);
      })
      .catch((err) => { if (!cancelled) setTargetError(friendly(err)); });
    return () => { cancelled = true; };
  }, [questionId, targetAttempt]);

  const examId = ((exam as Exam | undefined) ?? targetQuestion?.exam ?? "NEET-PG") as Exam;
  const isSolveLink = Boolean(questionId);

  // Read-only attempted-state view: opened from Result ("See Explanations" /
  // an Analysis card). Every question is pre-answered from stored data, no
  // live input, no timer, no submit — just browse with PREV/NEXT or swipe.
  const isReadOnly = search.get("readonly") === "1";
  const location = useLocation();
  const readOnlyState = location.state as {
    answers?: (number | null)[];
    reviewedQids?: string[];
    guessedQids?: string[];
    bookmarkedQids?: string[];
  } | null;
  const readOnlyAnswers = readOnlyState?.answers ?? [];
  const readOnlyReviewedQids = useMemo(() => new Set(readOnlyState?.reviewedQids ?? []), [readOnlyState]);
  const readOnlyGuessedQids = useMemo(() => new Set(readOnlyState?.guessedQids ?? []), [readOnlyState]);
  const readOnlyBookmarkedQids = useMemo(() => new Set(readOnlyState?.bookmarkedQids ?? []), [readOnlyState]);

  // source: custom vs direct
  const source = search.get("source") === "custom" ? "custom" : "direct";
  // mode: quiz vs guide (only relevant for custom modules)
  const moduleMode = (search.get("mode") ?? "guide") as "quiz" | "guide";
  const isCustom = source === "custom";
  const isQuizMode = isCustom && moduleMode === "quiz" && !isReadOnly;
  const isGuideMode = !isQuizMode; // direct PYQ + guide custom both behave the same inside

  const ids = (search.get("ids") ?? "").split(",").filter(Boolean);
  const topic = search.get("topic") ?? "all";
  const moduleId = search.get("moduleId") ?? "";

  // ── Build question pool ──
  const [pool, setPool] = useState<PYQQuestion[]>([]);
  const [poolReady, setPoolReady] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!examId || !targetReady) return;
    let cancelled = false;
    setPoolReady(false);

    (async () => {
      let result: PYQQuestion[];

      if (isSolveLink) {
        if (!targetQuestion) {
          result = [];
        } else {
          // The question itself plus 4 random neighbours (same topic when it has enough questions).
          // Only these few rows are fetched, not the whole subject.
          const topicCount = getManifest()[examId]?.[targetQuestion.subjectId]?.topics?.[targetQuestion.topicId] ?? 0;
          const selection = topicCount >= 5
            ? `${examId}:${targetQuestion.subjectId}:${targetQuestion.topicId}`
            : `${examId}:${targetQuestion.subjectId}`;
          const extras = await fetchQuiz([selection], 6);
          if (cancelled) return;
          const remaining = shuffle(extras.filter((q) => q.id !== targetQuestion.id)).slice(0, 4);
          result = [targetQuestion, ...remaining];
        }
      } else if (isCustom) {
        // Fetch exactly the questions in the id list (already cached when the module was just built).
        // The order from the ids param is kept (already shuffled in ModuleBuilder).
        const list = await stubsForIds(ids)
          .then((l) => (isReadOnly ? hydrate(l, readOnlyAnswers) : l))
          .catch(() => null);
        if (cancelled) return;
        setListFailed(!list);
        result = list ?? [];
      } else {
        // Direct PYQ: only the one subject from the route param, serial order
        // light list only: full questions arrive in blocks of 10 (useLazyPool)
        const list = await getList(examId, subjectId ?? "").catch(() => null);
        if (cancelled) return;
        setListFailed(!list);
        result = toStubs((list ?? []).filter((x) => topic === "all" || x.topicId === topic), examId, subjectId ?? "");
      }

      if (cancelled) return;
      setPool(result);
      setPoolReady(true);

      // Read-only view: seed every question's answer up front from the data
      // Result handed off, so the whole pool renders pre-answered/locked
      // immediately — no per-question fetch, no live timer, no re-submit.
      if (isReadOnly && readOnlyAnswers.length === result.length) {
        const seeded: QuizAnswer[] = result.map((q, i) => {
          // -1 = "the correct option", saved for a question that was never downloaded
          const sel = readOnlyAnswers[i] === -1 ? q.answer : readOnlyAnswers[i];
          return { qid: q.id, selected: sel, correct: sel !== null && sel === q.answer };
        });
        answersRef.current = seeded;
        setAnswers(seeded);
        setVisited(new Set(seeded.map((_, i) => i)));
      }
    })();

    return () => { cancelled = true; };
  }, [examId, targetReady, isSolveLink, targetQuestion?.id, isCustom, ids.join(","), subjectId, topic, reload]);

  // ── Restore starting index for direct PYQ (first unanswered) ──
  const [startIndexReady, setStartIndexReady] = useState(isSolveLink || isCustom);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (isSolveLink || isCustom || pool.length === 0) return;
    getAllAnswers().then((allAnswers) => {
      const answeredSet = new Set(allAnswers.map((a) => a.qid));
      const firstUnanswered = pool.findIndex((q) => !answeredSet.has(q.id));
      setIndex(firstUnanswered >= 0 ? firstUnanswered : 0);
      setStartIndexReady(true);

      // Seed the legend/navigator with every persisted answer for this pool —
      // not just the current question. Without this, answers from a prior
      // session only surface once the user actually revisits that question
      // (see the per-question resume below), leaving the navigator showing
      // "not visited" for genuinely-answered questions until then.
      const byQid = new Map(allAnswers.map((a) => [a.qid, a]));
      const seeded: QuizAnswer[] = [];
      const seededVisited = new Set<number>();
      pool.forEach((q, i) => {
        const a = byQid.get(q.id);
        if (!a) return;
        const wasCorrect = a.incorrect === undefined;
        seeded.push({
          qid: q.id,
          selected: wasCorrect ? q.answer : a.incorrect ?? null,
          correct: wasCorrect,
        });
        seededVisited.add(i);
      });
      if (seeded.length > 0) {
        answersRef.current = seeded;
        setAnswers(seeded);
        setVisited((prev) => {
          const next = new Set(prev);
          for (const i of seededVisited) next.add(i);
          return next;
        });
      }
    });
  }, [pool.length, isSolveLink, isCustom]);

  // ── Per-question state ──
  const [selected, setSelected] = useState<number | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [answers, setAnswers] = useState<QuizAnswer[]>([]);
  const [bookmarked, setBookmarked] = useState(false);
  const [feedback, setFeedback] = useState("");
  const { user } = useAuth();
  const [showSoftAuthPrompt, setShowSoftAuthPrompt] = useState(false);

  // Marked-for-review (persisted into CustomModuleHistoryEntry on finish,
  // and checkpointed into the draft along the way — see moduleDraft.ts —
  // so a resumed module doesn't lose its tags).
  const [reviewMarked, setReviewMarked] = useState<Set<string>>(new Set());
  const reviewMarkedRef = useRef<Set<string>>(new Set());
  useEffect(() => { reviewMarkedRef.current = reviewMarked; }, [reviewMarked]);

  // Guessing-answer self-tag (same persistence path as reviewMarked)
  const [guessMarked, setGuessMarked] = useState<Set<string>>(new Set());
  const guessMarkedRef = useRef<Set<string>>(new Set());
  useEffect(() => { guessMarkedRef.current = guessMarked; }, [guessMarked]);

  // Question navigator (legend grid bottom sheet)
  const [navigatorOpen, setNavigatorOpen] = useState(false);
  const [askAiOpen, setAskAiOpen] = useState(false);
  const [askAiImageFile, setAskAiImageFile] = useState<File | null>(null);

  // Read-only view's hybrid filter+legend sheet state
  const [readOnlyFilter, setReadOnlyFilter] = useState<StatusFilter>("all");
  const [hideOption, setHideOption] = useState(false);

  // Legend icon lives in the top navbar (universal placement across every
  // quiz-related page), not in this page's own header row. Registered here
  // so it's available as soon as the button might be tapped, unregistered
  // automatically on unmount/navigation away.
  useHeaderAction(
    !isSolveLink ? (
      <button
        type="button"
        onClick={() => setNavigatorOpen(true)}
        className="rounded-lg p-2 text-slate-300 hover:bg-slate-900"
        aria-label="Question navigator"
      >
        <LayoutGrid size={20} strokeWidth={1.8} />
      </button>
    ) : null,
    [isSolveLink]
  );

  // Not-visited tracking: every question index reached so far. Needed
  // because "not-answered" and "not-visited" both mean selected === null
  // in answersRef — only visiting is what distinguishes them.
  const [visited, setVisited] = useState<Set<number>>(() => new Set([0]));

  // ── Resume: rehydrate a custom module's draft answers from localStorage ──
  // (the IndexedDB row for this moduleId was already created in
  // ModuleBuilderSolve.beginQuiz; here we just restore the in-progress
  // answers if this session is a reload/return within the resume window)
  const [resumeChecked, setResumeChecked] = useState(!isCustom || !moduleId);
  const moduleExpiredRef = useRef(false);

  useEffect(() => {
    if (isReadOnly || !isCustom || !moduleId || pool.length === 0) return;
    let cancelled = false;
    (async () => {
      const entry = await getCustomModuleHistoryEntry(moduleId);
      if (cancelled) return;
      if (!entry) { setResumeChecked(true); return; }

      const draft = readModuleDraft(moduleId);
      const restoredAnswers = draft?.answers ?? entry.answers;
      // answered questions are needed to mark them; the rest stay placeholders
      const full = await hydrate(pool, restoredAnswers).catch(() => null);
      if (cancelled) return;
      if (!full) { setPool([]); setListFailed(true); return; }
      if (full !== pool) setPool(full);
      const rebuilt: QuizAnswer[] = full
        .map((q, i): QuizAnswer | null => {
          const sel = restoredAnswers[i];
          if (sel === null || sel === undefined) return null;
          return { qid: q.id, selected: sel, correct: sel === q.answer };
        })
        .filter((a): a is QuizAnswer => a !== null);

      // Guide mode has no resume time limit — only Exam mode's 2hr window applies.
      const withinWindow = entry.mode !== "quiz"
        ? true
        : Date.now() - new Date(entry.startedAt).getTime() < RESUME_WINDOW_MS;
      if (!withinWindow) {
        // Expired: still load whatever was answered so the imminent
        // auto-submit (below) has real data instead of an empty pool.
        answersRef.current = rebuilt;
        moduleExpiredRef.current = true;
        setResumeChecked(true);
        return;
      }

      // Exam mode: restore the countdown exactly where it was left (last
      // checkpoint), not the full pool.length * SECONDS_PER_QUESTION budget.
      // Background/away time is NOT deducted — leaving is treated like a pause.
      if (isQuizMode && draft && typeof draft.globalSecondsLeft === "number") {
        setGlobalSecondsLeft(draft.globalSecondsLeft);
      }

      // Restore review/guessing self-tags. entry.reviewedQids/guessedQids
      // only get written at finish, so the draft is the only place an
      // in-progress module's tags live — without this they silently reset
      // to empty on every resume.
      const restoredReviewed = new Set(draft?.reviewedQids ?? entry.reviewedQids ?? []);
      const restoredGuessed = new Set(draft?.guessedQids ?? entry.guessedQids ?? []);
      reviewMarkedRef.current = restoredReviewed;
      guessMarkedRef.current = restoredGuessed;
      setReviewMarked(restoredReviewed);
      setGuessMarked(restoredGuessed);

      if (rebuilt.length > 0) {
        answersRef.current = rebuilt;
        setAnswers(rebuilt);
        const answeredIndices = restoredAnswers
          .map((a, i) => (a !== null && a !== undefined ? i : -1))
          .filter((i) => i >= 0);
        if (answeredIndices.length > 0) {
          setVisited((prev) => {
            const next = new Set(prev);
            for (const i of answeredIndices) next.add(i);
            return next;
          });
        }
        // Land back on exactly where the user left off — the draft's
        // lastIndex — not a derived guess. Only fall back to "first
        // unanswered" when there's no draft to say where that was (e.g. the
        // draft was cleared but the DB row still has answers).
        const validDraftIndex =
          draft && Number.isInteger(draft.lastIndex) && draft.lastIndex >= 0 && draft.lastIndex < pool.length
            ? draft.lastIndex
            : null;
        if (validDraftIndex !== null) {
          setIndex(validDraftIndex);
        } else {
          const answeredSet = new Set(answeredIndices);
          const firstUnanswered = pool.findIndex((_, i) => !answeredSet.has(i));
          setIndex(firstUnanswered >= 0 ? firstUnanswered : 0);
        }
      }
      setResumeChecked(true);
    })();
    return () => { cancelled = true; };
  }, [isCustom, moduleId, pool.length, isQuizMode]);

  // Per-question timer (guide/direct)
  const [timerEnabled, setTimerEnabled] = useState(true);
  const [secondsLeft, setSecondsLeft] = useState(SECONDS_PER_QUESTION);

  // Global timer for quiz mode
  const totalSeconds = pool.length * SECONDS_PER_QUESTION;
  const [globalSecondsLeft, setGlobalSecondsLeft] = useState(totalSeconds);
  const [globalTimerRunning, setGlobalTimerRunning] = useState(true);
  const globalSecondsLeftRef = useRef(totalSeconds);
  useEffect(() => { globalSecondsLeftRef.current = globalSecondsLeft; }, [globalSecondsLeft]);

  // Persist the draft on every navigation (next/previous/goTo), not on every
  // tap — see moduleDraft.ts. Only for custom modules with a moduleId.
  // Takes the index explicitly (the target being navigated to) rather than
  // reading `index` from closure — this runs in the same tick as setIndex,
  // before the state update is applied, so the closure value would be stale.
  const persistDraft = useCallback((atIndex: number) => {
    if (isReadOnly || !isCustom || !moduleId || pool.length === 0) return;
    const answersBySlot = pool.map((q) => {
      const a = answersRef.current.find((x) => x.qid === q.id);
      return a?.selected ?? null;
    });
    // Score snapshot, using the SAME per-question .correct flags answersRef
    // already carries (set at selection time) — not re-derived here, so this
    // can never disagree with what finishQuiz itself would have computed.
    let correctCount = 0, skippedCount = 0;
    for (let i = 0; i < pool.length; i++) {
      const sel = answersBySlot[i];
      if (sel === null) { skippedCount++; continue; }
      const a = answersRef.current.find((x) => x.qid === pool[i].id);
      if (a?.correct) correctCount++;
    }
    const incorrectCount = pool.length - correctCount - skippedCount;
    writeModuleDraft({
      id: moduleId,
      answers: answersBySlot,
      lastIndex: atIndex,
      // Read via refs (not the state values) so this callback's identity
      // doesn't change every second the exam timer ticks, or every review/
      // guess tap.
      ...(isQuizMode ? { globalSecondsLeft: globalSecondsLeftRef.current } : {}),
      reviewedQids: Array.from(reviewMarkedRef.current),
      guessedQids: Array.from(guessMarkedRef.current),
      correctCount,
      incorrectCount,
      skippedCount,
    });
  }, [isReadOnly, isCustom, moduleId, pool, isQuizMode]);

  // pool loads asynchronously — totalSeconds is 0 on first render (pool still empty),
  // so the useState initializer above locks in 0 permanently unless we resync here.
  useEffect(() => {
    if (poolReady) setGlobalSecondsLeft(totalSeconds);
  }, [poolReady, totalSeconds]);

  // Modals
  const [showEarlyConfirm, setShowEarlyConfirm] = useState(false);
  const [showFinalConfirm, setShowFinalConfirm] = useState(false); // unanswered questions warning
  const [showFSExitModal, setShowFSExitModal] = useState(false);

  // Back-button handling reads these from inside a long-lived popstate listener.
  const fsModalOpenRef = useRef(false);        // is the exit-confirm modal open?
  const fsModalOpenedAtRef = useRef(0);        // when it opened (ms)
  const backExitRef = useRef(false);           // Back already triggered a home-exit
  const finishQuizRef = useRef<() => Promise<void>>(async () => {});
  const backToBuilderRef = useRef<() => void>(() => {});
  const finishingRef = useRef(false);        // quiz is being submitted or exited — ignore fullscreen/back events

  // Expired module (past the 2hr resume window): auto-submit with whatever
  // was answered, same as a timeout — never let the live quiz UI accept
  // further input on a module that's aged out. Placed after finishQuizRef's
  // declaration since it reads finishQuizRef.current.
  useEffect(() => {
    if (!resumeChecked || !moduleExpiredRef.current) return;
    void finishQuizRef.current();
  }, [resumeChecked]);
  const trapDepthRef = useRef(0);              // reserve entries currently below the quiz
  const topUpTraps = useCallback((force = false) => {
    // Chrome flags history entries a page adds WITHOUT a user gesture and skips them on Back
    // (Back then leaves the app instead of reaching the page). So the reserve is only built
    // while there is transient user activation (any tap/click); `force` is a last resort.
    const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (!force && ua && !ua.isActive) return;
    while (trapDepthRef.current < TRAP_RESERVE) {
      trapDepthRef.current += 1;
      window.history.pushState(
        { mediCetamolQuiz: true, depth: trapDepthRef.current },
        "",
        window.location.href
      );
    }
  }, []);
  useEffect(() => {
    fsModalOpenRef.current = showFSExitModal;
    if (showFSExitModal) fsModalOpenedAtRef.current = Date.now();
  }, [showFSExitModal]);

  // Detailed explanation
  const [detailedExplanation, setDetailedExplanation] = useState<string | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  const [startedAt] = useState(new Date().toISOString());

  // Refs (avoid stale closures in timers/effects)
  const selectedRef = useRef<number | null>(null);
  const answersRef = useRef<QuizAnswer[]>([]);
  const submittedRef = useRef(false);
  const feedbackTimerRef = useRef<number | null>(null);
  const globalTimerRunningRef = useRef(true);

  // ── Sync refs ──
  useEffect(() => { answersRef.current = answers; }, [answers]);
  useEffect(() => { submittedRef.current = submitted; }, [submitted]);
  useEffect(() => { globalTimerRunningRef.current = globalTimerRunning; }, [globalTimerRunning]);

  // ── Cleanup ──
  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  // ── Prevent browser back (custom modules + solve links) ──
  // Custom modules: block back entirely to protect an in-progress timed quiz.
  // Solve links (shared /solve/:id, including "PYQ of the Day"): back should
  // feel like leaving the site into the app, not getting stuck — so instead
  // of re-trapping the URL, send them to the homepage.
  useEffect(() => {
    if (!pool.length) return;
    // Direct PYQ, and the read-only attempted-state view: allow native back
    // navigation — nothing to protect (readOnly has no live progress, no
    // timer, no submit to guard against an accidental exit).
    if (!isCustom && !isSolveLink) return;
    if (isReadOnly) return;

    if (isSolveLink) {
      const state = { mediCetamolQuiz: true };
      window.history.pushState(state, "", window.location.href);
      const goHome = () => navigate("/", { replace: true });
      window.addEventListener("popstate", goHome);
      return () => window.removeEventListener("popstate", goHome);
    }

    // Custom module: keep a reserve of history entries under the quiz (built on user taps).
    const current = window.history.state as TrapState;
    trapDepthRef.current = current?.mediCetamolQuiz ? (current.depth ?? 0) : 0;
    topUpTraps();
    const onClick = () => topUpTraps();

    const onBack = (e: PopStateEvent) => {
      if (finishingRef.current) return; // submitting or exiting — let navigation proceed untouched
      // Back consumed one reserve entry — work out how many remain from where we landed.
      const landed = e.state as TrapState;
      trapDepthRef.current = landed?.mediCetamolQuiz ? (landed.depth ?? 0) : 0;

      // Back while the exit-confirm modal is already open: treat it as a second
      // Back press and send the user to the module builder (module stays resumable — not submitted).
      if (fsModalOpenRef.current) {
        // Leaving fullscreen with Back can also deliver a popstate in the same gesture —
        // ignore anything arriving right after the modal opened.
        if (Date.now() - fsModalOpenedAtRef.current < 600) {
          if (trapDepthRef.current === 0) topUpTraps(true);
          return;
        }
        if (!backExitRef.current) {
          backExitRef.current = true;
          backToBuilderRef.current();
        }
        return;
      }

      // No fullscreen to exit (installed app, or fullscreen unavailable): the first Back
      // opens the same modal — timer pauses, Back exits to the module builder, Continue resumes.
      // (While in fullscreen, leaving fullscreen is what opens it.)
      if (isStandalone() || !isFullscreen()) {
        if (isQuizMode) { setGlobalTimerRunning(false); persistDraft(index); }
        else setTimerEnabled(false);
        setShowFSExitModal(true);
      }

      // Nothing left in reserve: last resort so the next Back is still caught. Normally the
      // reserve is refilled by the next tap ("Continue" included), which is gesture-backed.
      if (trapDepthRef.current === 0) topUpTraps(true);
    };
    window.addEventListener("popstate", onBack);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("popstate", onBack);
      document.removeEventListener("click", onClick, true);
    };
  }, [pool.length, index, isCustom, isSolveLink, isQuizMode, isReadOnly, navigate, topUpTraps, persistDraft]);

  // ── Fullscreen management (custom modules only, never in read-only view) ──
  useEffect(() => {
    if (!isCustom || isStandalone() || isReadOnly) return; // installed app never enters fullscreen
    const onFSChange = () => {
      if (finishingRef.current) return; // we exited fullscreen ourselves on submit
      if (!isFullscreen()) {
        // User exited fullscreen
        if (isQuizMode) { setGlobalTimerRunning(false); persistDraft(index); }
        else setTimerEnabled(false);
        setShowFSExitModal(true);
      }
    };
    document.addEventListener("fullscreenchange", onFSChange);
    return () => document.removeEventListener("fullscreenchange", onFSChange);
  }, [isCustom, isQuizMode, isReadOnly, persistDraft, index]);

  // ── Load question state when index changes ──
  const question = pool[index];

  const lazy = useLazyPool(
    !isSolveLink && poolReady && startIndexReady,
    pool, index,
    (n) => isCustom ? blockByIds(pool, n) : getBlock(examId, subjectId ?? "", n, topic !== "all" ? topic : undefined),
    (list) => {
      const byId = new Map(list.map((q) => [q.id, q]));
      answersRef.current = answersRef.current.map((a) =>
        a.selected === -1 && byId.has(a.qid) ? { ...a, selected: byId.get(a.qid)!.answer } : a
      );
      setAnswers(answersRef.current);
      setPool((prev) => prev.some((q) => q.stub && byId.has(q.id)) ? prev.map((q) => byId.get(q.id) ?? q) : prev);
    },
    `${examId}|${subjectId}|${topic}|${ids.join(",")}`
  );

  useEffect(() => {
    setVisited((prev) => (prev.has(index) ? prev : new Set(prev).add(index)));
  }, [index]);

  useEffect(() => {
    if (!question) return;
    if (question.stub) { setTimerEnabled(false); return; } // wait for its block

    isBookmarked(question.id).then(setBookmarked).catch(() => setBookmarked(false));

    if (isQuizMode) {
      // In quiz mode we track selections in answersRef only, no "submitted" state per question
      const prev = answersRef.current.find((a) => a.qid === question.id);
      selectedRef.current = prev?.selected ?? null;
      setSelected(prev?.selected ?? null);
      setSubmitted(false);
      setTimedOut(false);
      setFeedback("");
      return;
    }

    // Guide / direct: restore prior answer if any
    const previousAnswer = answersRef.current.find((a) => a.qid === question.id);

    if (isReadOnly) {
      // Already fully seeded when the pool loaded — just reflect it, no
      // IndexedDB fetch, no timer, always "submitted" (locked/explanatory view).
      const sel = previousAnswer?.selected ?? null;
      selectedRef.current = sel;
      submittedRef.current = true;
      setSelected(sel);
      setSubmitted(true);
      setTimedOut(sel === null);
      setTimerEnabled(false);
      setFeedback("");
      return;
    }

    // For direct PYQ, also check IndexedDB to restore persisted answers.
    // Guard against stale async: if the question changes before this resolves, discard the result.
    let cancelled = false;
    if (!isCustom && !isSolveLink && !previousAnswer) {
      getQuestionAnswer(question.id).then((a) => {
        if (cancelled) return;
        if (a) {
          // Question was answered in a previous session — restore as "submitted".
          // `incorrect` holds the exact option picked when wrong; when absent
          // the question was answered correctly, so highlight the correct answer.
          const wasCorrect = a.incorrect === undefined;
          const syntheticAnswer: QuizAnswer = {
            qid: question.id,
            selected: wasCorrect ? question.answer : a.incorrect ?? null,
            correct: wasCorrect,
          };
          answersRef.current = [...answersRef.current.filter((x) => x.qid !== question.id), syntheticAnswer];
          selectedRef.current = syntheticAnswer.selected;
          submittedRef.current = true;
          setSelected(syntheticAnswer.selected);
          setSubmitted(true);
          setTimedOut(false); // a stored answer was always an actual pick, never a skip
        }
      });
    }

    const restoredSelection = previousAnswer?.selected ?? null;
    selectedRef.current = restoredSelection;
    submittedRef.current = Boolean(previousAnswer);
    setSelected(restoredSelection);
    setSubmitted(Boolean(previousAnswer));
    setTimedOut(Boolean(previousAnswer && previousAnswer.selected === null));
    setSecondsLeft(SECONDS_PER_QUESTION);
    setTimerEnabled(true);
    setFeedback("");

    return () => { cancelled = true; };
  }, [index, question?.id, question?.stub, isQuizMode, isCustom, isSolveLink, resumeChecked]);

  useEffect(() => {
    setDetailedExplanation(null);
    setShowDetails(false);
    setLoadingDetails(false);
    setAskAiImageFile(null);
  }, [question?.id]);

  // ── Per-question timer (guide mode + direct) ──
  useEffect(() => {
    if (isQuizMode) return;
    if (!timerEnabled || submitted || !question) return;
    if (secondsLeft <= 0) return;

    const timer = window.setInterval(() => {
      setSecondsLeft((value) => (value <= 1 ? 0 : value - 1));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isQuizMode, timerEnabled, submitted, question?.id, secondsLeft]);

  // React to the per-question timer hitting zero and auto-submit as skipped.
  // Kept as a separate effect (rather than nested inside the setSecondsLeft
  // updater above) so this real side effect always runs exactly once,
  // reliably flips `submitted`, and never leaves the question stuck.
  useEffect(() => {
    if (isQuizMode) return;
    if (submitted || !question) return;
    if (secondsLeft > 0) return;
    void submitCurrent(selectedRef.current, true);
  }, [isQuizMode, submitted, question?.id, secondsLeft]);

  // ── Global timer (quiz mode) ──
  // The clock stands still while there is no question on screen to answer.
  const clockHeld = !startIndexReady || !question || Boolean(question.stub) || lazy.failed;
  useEffect(() => {
    if (!isQuizMode || !poolReady || clockHeld) return;

    const timer = window.setInterval(() => {
      if (!globalTimerRunningRef.current) return;
      setGlobalSecondsLeft((value) => (value <= 1 ? 0 : value - 1));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isQuizMode, poolReady, clockHeld]);

  // Time up → submit. Kept out of the state updater above: calling finishQuiz (which sets
  // state and navigates) from inside an updater is a side effect during render.
  //
  // globalSecondsLeft starts at 0 (the pool is empty when the state is first created) and is
  // only filled in by the resync effect once the pool has loaded. Without the "armed" guard,
  // that initial 0 would be mistaken for "time is up" and the exam would submit itself the
  // moment it opened. So a 0 only counts as a timeout after we have seen a real value > 0.
  const timeUpArmedRef = useRef(false);
  useEffect(() => {
    if (!isQuizMode || !poolReady || pool.length === 0) return;
    if (globalSecondsLeft > 0) {
      timeUpArmedRef.current = true;
      return;
    }
    if (!timeUpArmedRef.current) return; // stale initial 0, not a real timeout
    void finishQuizRef.current();
  }, [isQuizMode, poolReady, pool.length, globalSecondsLeft]);

  // ─── Derived ────────────────────────────────────────────────────────────────

  const [explanations, setExplanations] = useState<Awaited<ReturnType<typeof loadExplanations>>>([]);

  useEffect(() => {
    if (!question || !examId) {
      setExplanations([]);
      return;
    }
    let cancelled = false;
    loadExplanations(examId, question.subjectId)
      .then((result) => { if (!cancelled) setExplanations(result); })
      .catch(() => { if (!cancelled) setExplanations([]); });
    return () => { cancelled = true; };
  }, [examId, question?.subjectId, question?.id, question?.stub]);

  const explanation = question
    ? explanations.find((x) => x.id === question.id)
    : undefined;

  const detailedAvailable = Boolean(
    question && examId && hasDetailedExplanation(examId, question.subjectId, question.id)
  );

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  const showFeedback = useCallback((message: string) => {
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    setFeedback(message);
    feedbackTimerRef.current = window.setTimeout(() => setFeedback(""), 1200);
  }, []);

  async function submitCurrent(choice: number | null = selectedRef.current, timeout = false) {
    if (submittedRef.current || !question) return;

    if (question.stub) return;
    const correct = choice !== null && choice === question.answer;
    const nextAnswers: QuizAnswer[] = [
      ...answersRef.current.filter((a) => a.qid !== question.id),
      { qid: question.id, selected: choice, correct },
    ];

    answersRef.current = nextAnswers;
    submittedRef.current = true;
    setAnswers(nextAnswers);
    setSubmitted(true);
    // "Skipped" styling (sky, not green) applies whenever nothing was
    // selected at submit time — whether from the timer running out or the
    // user hitting Submit with no choice made.
    setTimedOut(choice === null);

    if (timeout) setSecondsLeft(0);

    // Persistence is best-effort: a storage failure must never break the quiz UI.
    try {
      if (!isCustom && !isSolveLink) {
        await recordDirectAnswer(question.id, correct, choice);
        if (!user) {
          const total = (await getAllAnswers()).length;
          if (checkDqbMilestone(total)) setShowSoftAuthPrompt(true);
        }
      }
      // Daily streak counts an actual attempt in any mode — Direct QBank,
      // custom module, or a shared /solve/:id link — but never a skip/timeout.
      if (choice !== null) {
        await recordDailyActivity(correct);
        if (!user) {
          const info = computeStreak(await getDailyActivity());
          if (checkStreakMilestone(info.days)) setShowSoftAuthPrompt(true);
        }
      }
    } catch (err) {
      console.error("Could not record answer", err);
    }
    persistDraft(index); // checkpoint: this question is now locked in, don't lose it on close
  }

  const finishQuiz = useCallback(async () => {
    if (finishingRef.current) return; // double-fire guard (timer + button + back)
    finishingRef.current = true;

    setShowFinalConfirm(false);
    setShowFSExitModal(false);
    setGlobalTimerRunning(false);
    setTimerEnabled(false);

    // For quiz mode: build final answers for all questions (unanswered = skipped)
    const finalAnswers: QuizAnswer[] = pool.map((q) => {
      const existing = answersRef.current.find((a) => a.qid === q.id);
      if (existing) return existing;
      return { qid: q.id, selected: null, correct: false };
    });

    // Quiz mode records nothing per-question (see flushCurrentQuizSelection —
    // it only updates local state), so the whole module's daily-activity
    // credit has to land here, in bulk, on finish. Guide mode already
    // recorded each question via submitCurrent as it was answered, so this
    // only runs for isQuizMode to avoid double-counting.
    if (isQuizMode) {
      try {
        const answered = finalAnswers.filter((a) => a.selected !== null);
        await recordDailyActivityBatch(answered.filter((a) => a.correct).length, answered.length);
        if (!user) {
          const info = computeStreak(await getDailyActivity());
          if (checkStreakMilestone(info.days)) setShowSoftAuthPrompt(true);
        }
      } catch (err) {
        console.error("Could not record quiz-mode daily activity", err);
      }
    }

    // Fold the finished module into its history row (created up-front in
    // ModuleBuilderSolve) — final answers + counts, no longer resumable.
    if (isCustom && moduleId) {
      try {
        const existing = await getCustomModuleHistoryEntry(moduleId);
        const correctCount = finalAnswers.filter((a) => a.correct).length;
        const incorrectCount = finalAnswers.filter((a) => a.selected !== null && !a.correct).length;
        const skippedCount = finalAnswers.filter((a) => a.selected === null).length;
        await saveCustomModuleHistory({
          id: moduleId,
          exam: examId,
          mode: existing?.mode ?? (isQuizMode ? "quiz" : "guide"),
          startedAt: existing?.startedAt ?? moduleId, // preserve original start time — moduleId itself was set from it, as a fallback
          finishedAt: new Date().toISOString(),
          subjectLabel: existing?.subjectLabel ?? "Custom module",
          questionIds: pool.map((q) => q.id),
          answers: finalAnswers.map((a) => a.selected),
          reviewedQids: pool.map((q) => q.id).filter((qid) => reviewMarked.has(qid)),
          guessedQids: pool.map((q) => q.id).filter((qid) => guessMarked.has(qid)),
          correctCount,
          incorrectCount,
          skippedCount,
        });
        // Signed-in users: push this finished module to the cloud (not awaited).
        void syncAfterModuleFinish();
      } catch (err) {
        console.error("saveCustomModuleHistory failed", err);
      }
      clearModuleDraft(moduleId);
    }

    // Navigate FIRST, leave fullscreen afterwards. Exiting fullscreen while the quiz
    // page is still mounted resizes the viewport and can leave a black frame on Android.
    navigate(`/result/${examId}`, {
      replace: true,
      state: {
        total: pool.length,
        answers: finalAnswers,
        questions: pool,
        custom: isCustom,
        examFinished: true,
        reviewedQids: Array.from(reviewMarked),
        guessedQids: Array.from(guessMarked),
      },
    });
    window.setTimeout(exitFS, 150);
  }, [pool, examId, isCustom, startedAt, navigate, moduleId, isQuizMode, reviewMarked, guessMarked, user]);
  finishQuizRef.current = finishQuiz;

  // In quiz mode, save/update the current question's selection into answersRef.
  // Must overwrite any existing entry (not just add when missing) so that
  // changing a previously-picked answer and then navigating away persists the change.
  const flushCurrentQuizSelection = useCallback(() => {
    if (!question) return;
    const sel = selectedRef.current;
    const existing = answersRef.current.find((a) => a.qid === question.id);
    if (sel === null) {
      // No selection: drop any stale saved answer for this question so it stays unanswered.
      if (existing) {
        const nextAnswers = answersRef.current.filter((a) => a.qid !== question.id);
        answersRef.current = nextAnswers;
        setAnswers(nextAnswers);
      }
      return;
    }
    if (existing && existing.selected === sel) return; // already in sync
    const correct = sel === question.answer;
    const nextAnswers: QuizAnswer[] = [
      ...answersRef.current.filter((a) => a.qid !== question.id),
      { qid: question.id, selected: sel, correct },
    ];
    answersRef.current = nextAnswers;
    setAnswers(nextAnswers);
  }, [question]);

  const requestFinalSubmit = useCallback(() => {
    if (isQuizMode) {
      // Flush the current question's selection into answersRef before counting.
      // The last question has no NEXT button to trigger the flush that next() does,
      // so the selection lives only in selectedRef until we explicitly save it here.
      flushCurrentQuizSelection();
      // Check unanswered
      const unanswered = pool.filter(
        (q) => !answersRef.current.find((a) => a.qid === q.id && a.selected !== null)
      ).length;
      if (unanswered > 0) {
        setShowFinalConfirm(true);
        return;
      }
      void finishQuiz();
      return;
    }

    // Guide / direct: answers are locked in once submitted, so there's nothing
    // to go back and change — skip the "you have N left" confirmation and
    // just finish directly.
    const isLast = index === pool.length - 1;
    if (isLast) {
      void finishQuiz();
      return;
    }

    // Early exit from non-last question
    setShowEarlyConfirm(true);
  }, [isQuizMode, index, pool, finishQuiz, flushCurrentQuizSelection]);

  // Compute and apply the (selected, submitted, timedOut) state for a target
  // question synchronously, in the same handler as setIndex, so the freshly
  // rendered question never briefly shows the previous question's state
  // (e.g. stale correct/wrong colors) before the effect corrects it.
  const applyQuestionState = useCallback((targetQuestion: PYQQuestion) => {
    const previousAnswer = answersRef.current.find((a) => a.qid === targetQuestion.id);
    const restoredSelection = previousAnswer?.selected ?? null;
    selectedRef.current = restoredSelection;
    setSelected(restoredSelection);
    if (isQuizMode) {
      submittedRef.current = false;
      setSubmitted(false);
      setTimedOut(false);
    } else {
      submittedRef.current = Boolean(previousAnswer);
      setSubmitted(Boolean(previousAnswer));
      setTimedOut(Boolean(previousAnswer && previousAnswer.selected === null));
      // Reset the timer in the same batch as the index change. If it were left at 0 (a
      // timed-out question), the new question would render with secondsLeft = 0 and the
      // auto-submit effect would instantly skip it — and every question after it.
      setSecondsLeft(SECONDS_PER_QUESTION);
    }
  }, [isQuizMode]);

  // ─── Read-only navigator meta (C/I/S + review/guessing/bookmark flags) ────
  // Declared here (before next/previous, which depend on it) rather than near
  // the grid render further down — a useCallback's dependency array is
  // evaluated immediately during render, unlike an effect body, so anything
  // it references must already be declared above it in the same render pass.
  const readOnlyMeta: ReadOnlyQuestionMeta[] = pool.map((q) => {
    const ans = answers.find((a) => a.qid === q.id);
    const status: ReadOnlyStatus =
      ans === undefined || ans.selected === null ? "skipped" : ans.correct ? "correct" : "incorrect";
    return {
      status,
      reviewed: readOnlyReviewedQids.has(q.id),
      guessing: readOnlyGuessedQids.has(q.id),
      bookmarked: readOnlyBookmarkedQids.has(q.id),
    };
  });

  const readOnlyMatchesFilter = (m: ReadOnlyQuestionMeta) => {
    if (readOnlyFilter === "all") return true;
    if (readOnlyFilter === "correct") return m.status === "correct";
    if (readOnlyFilter === "incorrect") return m.status === "incorrect";
    if (readOnlyFilter === "skipped") return m.status === "skipped";
    if (readOnlyFilter === "reviewed") return m.reviewed;
    if (readOnlyFilter === "guessing") return m.guessing;
    if (readOnlyFilter === "bookmark") return m.bookmarked;
    return true;
  };
  // Indices into the full pool that pass the active filter — PREV/NEXT/swipe
  // and the grid all navigate within this filtered subset when read-only.
  const readOnlyVisibleIndices = readOnlyMeta
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => readOnlyMatchesFilter(m))
    .map(({ i }) => i);

  // If the current question doesn't match a newly-picked filter, auto-jump
  // to the first question that does, so PREV/NEXT never end up softlocked.
  useEffect(() => {
    if (!isReadOnly || pool.length === 0) return;
    if (readOnlyVisibleIndices.includes(index)) return;
    if (readOnlyVisibleIndices.length === 0) return; // nothing matches — grid will show the empty state
    const target = readOnlyVisibleIndices[0];
    applyQuestionState(pool[target]);
    setIndex(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnlyFilter]);

  const next = useCallback(() => {
    if (isReadOnly) {
      const pos = readOnlyVisibleIndices.indexOf(index);
      if (pos === -1 || pos >= readOnlyVisibleIndices.length - 1) return;
      const target = readOnlyVisibleIndices[pos + 1];
      applyQuestionState(pool[target]);
      setIndex(target);
      window.scrollTo({ top: 0, behavior: "auto" });
      return;
    }
    if (isQuizMode) {
      // In quiz mode: save current selection then move on (no submit requirement)
      flushCurrentQuizSelection();
      if (index < pool.length - 1) {
        applyQuestionState(pool[index + 1]);
        setIndex((i) => i + 1);
        window.scrollTo({ top: 0, behavior: "auto" });
        persistDraft(index + 1);
      }
      return;
    }
    if (!submittedRef.current || index >= pool.length - 1) return;
    applyQuestionState(pool[index + 1]);
    setIndex((i) => i + 1);
    window.scrollTo({ top: 0, behavior: "auto" });
    persistDraft(index + 1);
  }, [isReadOnly, readOnlyVisibleIndices, isQuizMode, index, pool, flushCurrentQuizSelection, applyQuestionState, persistDraft]);

  const previous = useCallback(() => {
    if (isReadOnly) {
      const pos = readOnlyVisibleIndices.indexOf(index);
      if (pos <= 0) return;
      const target = readOnlyVisibleIndices[pos - 1];
      applyQuestionState(pool[target]);
      setIndex(target);
      window.scrollTo({ top: 0, behavior: "auto" });
      return;
    }
    if (isQuizMode) {
      if (index <= 0) return;
      flushCurrentQuizSelection();
      applyQuestionState(pool[index - 1]);
      setIndex((i) => i - 1);
      window.scrollTo({ top: 0, behavior: "auto" });
      persistDraft(index - 1);
      return;
    }
    if (!submittedRef.current || index <= 0) return;
    applyQuestionState(pool[index - 1]);
    setIndex((i) => i - 1);
    persistDraft(index - 1);
  }, [isReadOnly, readOnlyVisibleIndices, isQuizMode, index, pool, flushCurrentQuizSelection, applyQuestionState, persistDraft]);

  // Swipe navigation for read-only attempted-state view (left = next, right =
  // previous). A horizontal-dominant swipe past SWIPE_THRESHOLD px triggers
  // navigation; anything smaller/vertical is treated as a scroll, not a swipe.
  const SWIPE_THRESHOLD = 60;
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const handleSwipeStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  }, []);
  const handleSwipeEnd = useCallback((e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) < Math.abs(dy)) return;
    if (dx < 0) next();
    else previous();
  }, [next, previous]);

  // Jump directly to a question via the legend navigator.
  const goTo = useCallback((target: number) => {
    if (target < 0 || target >= pool.length || target === index) {
      setNavigatorOpen(false);
      return;
    }
    if (isQuizMode) {
      flushCurrentQuizSelection();
    } else if (!submittedRef.current) {
      // Guide/direct: current question isn't submitted yet — nothing to flush,
      // just allow the jump (answer stays unrecorded, same as skipping via Next).
    }
    applyQuestionState(pool[target]);
    setIndex(target);
    setNavigatorOpen(false);
    window.scrollTo({ top: 0, behavior: "auto" });
    persistDraft(target);
  }, [pool, index, isQuizMode, flushCurrentQuizSelection, applyQuestionState, persistDraft]);

  const toggleReview = useCallback(() => {
    if (!question) return;
    const next = new Set(reviewMarkedRef.current);
    if (next.has(question.id)) next.delete(question.id);
    else next.add(question.id);
    reviewMarkedRef.current = next; // update ref synchronously so the persistDraft call below reads the new value, not last render's
    setReviewMarked(next);
    persistDraft(index); // checkpoint immediately — don't wait for the next nav to save this tag
  }, [question, index, persistDraft]);

  const toggleGuessing = useCallback(() => {
    if (!question) return;
    const next = new Set(guessMarkedRef.current);
    if (next.has(question.id)) next.delete(question.id);
    else next.add(question.id);
    guessMarkedRef.current = next;
    setGuessMarked(next);
    persistDraft(index);
  }, [question, index, persistDraft]);

  const handleOptionSelect = (choice: number) => {
    if (!isQuizMode && submittedRef.current) return;

    // Guide / direct: tapping an option locks it in and submits immediately.
    if (!isQuizMode) {
      if (!timerEnabled) return; // timer paused
      selectedRef.current = choice;
      setSelected(choice);
      void submitCurrent(choice);
      return;
    }

    if (selectedRef.current === choice) {
      selectedRef.current = null;
      setSelected(null);
      return;
    }
    selectedRef.current = choice;
    setSelected(choice);
  };

  // Background prefetch of the detailed explanation for the question on screen
  // (guide/direct only). It only fills the cache/state — it never opens the
  // section; the user still taps VIEW DETAILED EXPLANATION.
  useEffect(() => {
    if (isQuizMode || !question || !examId || !detailedAvailable) return;
    let cancelled = false;
    loadDetailedExplanation(examId, question.subjectId, question.id)
      .then((content) => { if (!cancelled && content) setDetailedExplanation(content); })
      .catch(() => { /* best-effort; the button still loads on tap */ });
    return () => { cancelled = true; };
  }, [question?.id, examId, detailedAvailable, isQuizMode]);

  const toggleDetails = async () => {
    if (!question || !examId || !detailedAvailable) return;
    if (showDetails) return;
    if (!detailedExplanation) {
      setLoadingDetails(true);
      const content = await loadDetailedExplanation(examId, question.subjectId, question.id);
      setDetailedExplanation(content);
      setLoadingDetails(false);
      if (!content) { showFeedback("Detailed explanation unavailable"); return; }
    }
    setShowDetails(true);
  };

  const askAI = () => {
    if (!question) return;
    setAskAiOpen(true);
    // Pre-build the branded share-card (question + image + options) once per
    // question so it's ready before any app tap — same renderer as the Share
    // button. Only for image questions; text-only questions stay text-only.
    if (question.image && !askAiImageFile) {
      void buildShareCardFile(question).then(setAskAiImageFile);
    }
  };



  const bookmark = async () => {
    if (!question) return;
    const result = await toggleBookmark(question.id);
    setBookmarked(result.bookmarked);
  };

  const handleFSContinue = () => {
    setShowFSExitModal(false);
    requestFS();
    if (isQuizMode) setGlobalTimerRunning(true);
    else setTimerEnabled(true);
  };

  // Leaves without submitting — the module's skeleton history row (saved up-front
  // in ModuleBuilderSolve) is left as-is, so it stays resumable like a closed tab.
  const handleBackToBuilder = useCallback(() => {
    if (finishingRef.current) return; // double-fire guard (modal button + trapped back)
    finishingRef.current = true;
    setShowFSExitModal(false);
    setGlobalTimerRunning(false);
    setTimerEnabled(false);
    navigate(`/module/${examId}`, { replace: true });
    window.setTimeout(exitFS, 150);
  }, [navigate, examId]);
  backToBuilderRef.current = handleBackToBuilder;

  const handleGlobalPauseToggle = () => {
    setGlobalTimerRunning((v) => {
      if (v) persistDraft(index); // pausing: checkpoint the exact time left
      return !v;
    });
  };

  // ─── Derived display values ───────────────────────────────────────────────

  // Per-question timer display
  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const ss = String(secondsLeft % 60).padStart(2, "0");
  const timerProgress = (secondsLeft / SECONDS_PER_QUESTION) * 100;
  const danger = secondsLeft <= LAST_TEN_SECONDS && !submitted && !isQuizMode;

  // Global timer display
  const gTotal = pool.length * SECONDS_PER_QUESTION;
  const gMm = String(Math.floor(globalSecondsLeft / 60)).padStart(2, "0");
  const gSs = String(globalSecondsLeft % 60).padStart(2, "0");
  const globalTimerProgress = (globalSecondsLeft / gTotal) * 100;
  const globalDanger = globalSecondsLeft <= 60;

  // Quiz mode: is question section blurred?
  const isBlurred = (isCustom && showFSExitModal) ||
    (isQuizMode && !globalTimerRunning && !showFSExitModal);

  // Guide/direct: bar only appears once the question is answered (tap-to-submit).
  const showBottomBar = isReadOnly || isQuizMode || submitted;

  const actionClass =
    "rounded-xl border border-slate-700 bg-slate-800 px-4 py-3.5 text-sm font-semibold text-slate-200 hover:bg-slate-750";
  const solveMoreClass =
    "rounded-xl border border-transparent bg-accent px-4 py-3.5 text-sm font-bold text-accent-ink shadow-lg shadow-accent/20 hover:brightness-110";

  // ─── Unanswered count (for quiz mode submit) ──────────────────────────────
  const unansweredCount = pool.filter(
    (q) => !answersRef.current.find((a) => a.qid === q.id && a.selected !== null)
  ).length;

  // ─── Navigator grid statuses ───────────────────────────────────────────────
  const navStatuses: NavStatus[] = pool.map((q, i) => {
    const ans = answers.find((a) => a.qid === q.id);
    const isAnswered = Boolean(ans && ans.selected !== null);
    const isReview = reviewMarked.has(q.id);
    if (isAnswered && isReview) return "answered-review";
    if (isReview) return "review";
    if (isAnswered) return "answered";
    if (visited.has(i)) return "not-answered";
    return "not-visited";
  });
  const navGuessedIndices = new Set(
    pool.map((q, i) => (guessMarked.has(q.id) ? i : -1)).filter((i) => i >= 0)
  );

  if (targetError || listFailed || lazy.failed) {
    return (
      <main className="mx-auto max-w-md px-4 py-16 text-center">
        <p className="text-sm text-slate-300">{targetError || friendly()}</p>
        <button type="button" onClick={() => (targetError ? setTargetAttempt((n) => n + 1) : listFailed ? setReload((n) => n + 1) : lazy.retry())}
          className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink">
          Try again
        </button>
      </main>
    );
  }

  if (!targetReady || !startIndexReady || !poolReady || !pool.length || question?.stub) {
    if (!targetReady || !startIndexReady || !poolReady || question?.stub) {
      return (
        <main
          className="relative mx-auto min-h-dvh w-full max-w-4xl px-1 pb-24 sm:px-2"
          aria-busy="true"
          aria-label="Loading question"
        >
          <div className="mb-2 mt-1 flex items-center justify-between gap-2 px-1">
            <span className="h-4 w-12 animate-pulse rounded bg-slate-800" />
            <span className="h-8 w-24 animate-pulse rounded-lg bg-slate-800/70" />
          </div>
          <section className="w-full rounded-xl border border-slate-800 bg-slate-900/70 px-2.5 py-3 sm:px-4 sm:py-5">
            <div className="space-y-2">
              <p className="h-4 w-full animate-pulse rounded bg-slate-800" />
              <p className="h-4 w-11/12 animate-pulse rounded bg-slate-800" />
              <p className="h-4 w-2/3 animate-pulse rounded bg-slate-800/70" />
            </div>
            <div className="mt-4 space-y-2 pb-3">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="flex w-full items-start gap-3 rounded-xl border border-slate-800 p-3"
                >
                  <span className="h-7 w-7 shrink-0 animate-pulse rounded-lg bg-slate-800" />
                  <span className="mt-1.5 h-4 w-3/4 animate-pulse rounded bg-slate-800/70" />
                </div>
              ))}
            </div>
          </section>
        </main>
      );
    }
    return (
      <main className="mx-auto max-w-3xl px-3 py-12 text-center">
        <h1 className="text-xl font-bold">No questions available</h1>
        <p className="mt-2 text-sm text-slate-400">Add verified PYQs to this section first.</p>
        <Link
          to={`/pyqs/${exam}`}
          className="mt-5 inline-flex rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink"
        >
          Back to PYQs
        </Link>
      </main>
    );
  }

  return (
    <main className={`relative mx-auto w-full max-w-4xl px-1 sm:px-2 ${showBottomBar ? "pb-24" : "pb-4"}`}>

      {/* ── Global timer bar (quiz mode) ── */}
      {isQuizMode && (
        <>
        <div className="sticky top-14 z-30 -mx-1 bg-page-deep/95 px-1 pb-1 pt-[0.5px] backdrop-blur">
          <div
            className={`h-1 overflow-hidden rounded-full ${globalDanger ? "bg-red-950/70" : "bg-slate-900"}`}
          >
            <div
              className={`h-full transition-[width] duration-1000 ease-linear ${globalDanger ? "bg-red-500" : "bg-accent"}`}
              style={{ width: `${globalTimerProgress}%` }}
            />
          </div>
        </div>
          <div className="mb-2 mt-1 flex items-center justify-between gap-2 px-1">
            <span className="text-xs font-medium text-slate-400">
              {index + 1}/{pool.length}
            </span>
            <div className="flex items-center gap-2">
              {/* Global timer + pause */}
              <div
                className={`inline-flex items-center overflow-hidden rounded-lg border ${
                  globalDanger
                    ? "border-red-900/70 bg-red-950/30 text-red-400"
                    : "border-slate-800 text-slate-400"
                }`}
              >
                <button
                  type="button"
                  onClick={handleGlobalPauseToggle}
                  className="flex min-h-10 items-center px-2.5 py-2"
                  aria-label={globalTimerRunning ? "Pause timer" : "Resume timer"}
                >
                  {globalTimerRunning ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <span className="border-l border-slate-800 px-2.5 py-2 text-xs font-medium">
                  {gMm}:{gSs}
                </span>
              </div>
              <button
                type="button"
                onClick={bookmark}
                className="rounded-lg p-2 text-slate-400 transition-colors hover:text-slate-200"
                aria-label={bookmarked ? "Remove bookmark" : "Bookmark"}
              >
                <Bookmark size={21} strokeWidth={1.8} fill={bookmarked ? "currentColor" : "none"} />
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── Per-question timer bar (guide/direct) ── */}
      {!isQuizMode && (
        <>
          {!isReadOnly && (
            <div className="sticky top-14 z-30 -mx-1 bg-page-deep/95 px-1 pb-1 pt-[0.5px] backdrop-blur">
            <div
              className={`h-1 overflow-hidden rounded-full ${danger ? "bg-red-950/70" : "bg-slate-900"}`}
              aria-label={`Time remaining ${mm}:${ss}`}
            >
              <div
                className={`h-full transition-[width] duration-1000 ease-linear ${danger ? "bg-red-500" : "bg-accent"}`}
                style={{ width: `${timerProgress}%` }}
              />
            </div>
            </div>
          )}

          <div className="mb-2 mt-1 flex items-center justify-between gap-2 px-1">
            {(!isCustom && !isSolveLink) || isReadOnly ? (
              <button
                type="button"
                onClick={() => navigate(-1)}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-slate-300"
                aria-label="Back"
              >
                <ChevronLeft size={14} />
                {index + 1}/{pool.length}
              </button>
            ) : (
              <span className="text-xs font-medium text-slate-400">
                {index + 1}/{pool.length}
              </span>
            )}
            <div className="flex items-center gap-2">
              {!isReadOnly && (
                <div
                  className={`inline-flex items-center overflow-hidden rounded-lg border ${
                    danger
                      ? "border-red-900/70 bg-red-950/30 text-red-400"
                      : "border-slate-800 text-slate-400"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setTimerEnabled((v) => !v)}
                    disabled={submitted}
                    className="flex min-h-10 items-center px-2.5 py-2 disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label={timerEnabled ? "Pause timer" : "Resume timer"}
                  >
                    {timerEnabled ? <Pause size={13} /> : <Play size={13} />}
                  </button>
                  <span className="border-l border-slate-800 px-2.5 py-2 text-xs font-medium">
                    {mm}:{ss}
                  </span>
                </div>
              )}
              <button
                type="button"
                onClick={bookmark}
                className="rounded-lg p-2 text-slate-400 transition-colors hover:text-slate-200"
                aria-label={bookmarked ? "Remove bookmark" : "Bookmark"}
              >
                <Bookmark size={21} strokeWidth={1.8} fill={bookmarked ? "currentColor" : "none"} />
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── Question card (blurred in quiz mode when paused/fullscreen exited) ── */}
      <div
        className={`transition-[filter] duration-300 ${
          isBlurred || (isQuizMode && !globalTimerRunning) ? "blur-sm pointer-events-none select-none" : ""
        }`}
        onTouchStart={isReadOnly ? handleSwipeStart : undefined}
        onTouchEnd={isReadOnly ? handleSwipeEnd : undefined}
      >
        <QuestionCard
          key={question.id}
          question={question}
          selected={selected}
          submitted={isQuizMode ? false : submitted}
          timedOut={isQuizMode ? false : timedOut}
          bookmarked={bookmarked}
          onSelect={handleOptionSelect}
          onBookmark={bookmark}
          onShareFeedback={showFeedback}
          hideMarking={isReadOnly && hideOption}
        />

        {/* Guessing Answer + Mark to Review: self-tags below the question card.
            Whole row (icon + text) is tappable. Review row lives here in every
            mode except Exam mode (there it stays in the bottom bar). */}
        {!isSolveLink && !isReadOnly && question && (
          <div className="mt-2">
            <button
              type="button"
              onClick={toggleGuessing}
              aria-pressed={guessMarked.has(question.id)}
              aria-label={guessMarked.has(question.id) ? "Unmark guessing answer" : "Mark as guessing answer"}
              className="flex w-full items-center gap-2.5 rounded-lg text-left"
            >
              <span className={`grid h-7 w-9 shrink-0 place-items-center transition-colors ${
                guessMarked.has(question.id) ? "text-amber-300" : "text-slate-500"
              }`}>
                <HelpCircle size={22} strokeWidth={2} />
              </span>
              <span className={`text-sm ${guessMarked.has(question.id) ? "text-amber-300" : "text-slate-400"}`}>Guessing Answer</span>
            </button>
            {!isQuizMode && (
              <button
                type="button"
                onClick={toggleReview}
                aria-pressed={reviewMarked.has(question.id)}
                aria-label={reviewMarked.has(question.id) ? "Unmark for review" : "Mark for review"}
                className="flex w-full items-center gap-2.5 rounded-lg text-left"
              >
                <span className="grid h-7 w-9 shrink-0 place-items-center">
                  <span className={`grid h-[21px] w-[21px] place-items-center rounded-full border-[2.5px] transition-colors ${
                    reviewMarked.has(question.id)
                      ? "border-violet-300 text-violet-300"
                      : "border-slate-500 text-slate-500"
                  }`}>
                    <Flag size={11} strokeWidth={2.4} fill={reviewMarked.has(question.id) ? "currentColor" : "none"} />
                  </span>
                </span>
                <span className={`text-sm ${reviewMarked.has(question.id) ? "text-violet-300" : "text-slate-400"}`}>Mark to Review</span>
              </button>
            )}
          </div>
        )}

        {/* Explanation (guide/direct only) */}
        {!isQuizMode && submitted && question && (
          <section className="mt-6 w-full rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-4 sm:px-5">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Explanation
              </p>
              <button
                type="button"
                onClick={askAI}
                className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 shadow-sm transition-colors hover:bg-slate-700 hover:text-slate-50 active:bg-slate-700"
                aria-label="Ask AI"
              >
                <Sparkles size={15} />
                <span>Ask AI</span>
              </button>
            </div>

            {explanation ? (
              <p className="mt-2 whitespace-pre-line text-sm leading-6 text-slate-300">
                {/* **text** is shown in bold */}
                {explanation.e.split(/\*\*(.+?)\*\*/g).map((part, i) =>
                  i % 2 ? <strong key={i} className="font-bold">{part}</strong> : part
                )}
              </p>
            ) : (
              <div className="mt-3">
                <p className="text-sm leading-6 text-slate-400">Explanation not available yet.</p>
                <button
                  type="button"
                  onClick={askAI}
                  className="group mt-1.5 flex w-full items-end justify-end gap-1 text-right"
                  aria-label="Get an AI explanation for this question"
                >
                  <span className="text-xs italic leading-5 text-slate-400 underline decoration-slate-700 decoration-dotted underline-offset-4 transition-colors group-hover:text-slate-300 group-hover:decoration-slate-500">
                    Get an AI explanation for this question
                  </span>
                  <CornerRightUp
                    size={15}
                    strokeWidth={1.8}
                    className="mb-0.5 shrink-0 text-slate-600 transition-colors group-hover:text-slate-400"
                  />
                </button>
              </div>
            )}

            {explanation && detailedAvailable && (
              <>
                {!showDetails && (
                <button
                  type="button"
                  onClick={toggleDetails}
                  disabled={loadingDetails}
                  className="mt-3 inline-flex items-center rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-750 disabled:opacity-60"
                >
                  {loadingDetails ? "LOADING..." : "VIEW DETAILED EXPLANATION ↓"}
                </button>
                )}
                {showDetails && detailedExplanation && (
                  <div className="mt-4 border-t border-slate-800 pt-4">
                    <MarkdownContent
                      content={detailedExplanation}
                      baseUrl={explanationBaseUrl(examId, question.subjectId, question.id)}
                    />
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>

      {/* ── Feedback toast ── */}
      <div
        className={`pointer-events-none fixed bottom-[5.25rem] left-1/2 z-40 -translate-x-1/2 rounded-lg border border-slate-700 bg-slate-900/95 px-3 py-2 text-xs text-slate-200 shadow-lg transition-opacity ${
          feedback ? "opacity-100" : "opacity-0"
        }`}
        aria-live="polite"
      >
        {feedback}
      </div>

      {/* ── Modal: Early exit (non-last question, guide/direct) ── */}
      {showEarlyConfirm && (
        <Modal>
          <h2 className="text-center text-lg font-semibold text-slate-100">Are you sure?</h2>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => void finishQuiz()}
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-sm font-semibold text-slate-100"
            >
              Yes
            </button>
            <button
              type="button"
              onClick={() => setShowEarlyConfirm(false)}
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-sm font-semibold text-slate-100"
            >
              Go Back
            </button>
          </div>
        </Modal>
      )}

      {/* ── Modal: Unanswered questions warning ── */}
      {showFinalConfirm && (
        <Modal>
          <h2 className="text-center text-lg font-semibold text-slate-100">Are you sure?</h2>
          <p className="mt-2 text-center text-sm text-slate-400">
            You have {unansweredCount} question{unansweredCount === 1 ? "" : "s"} left
          </p>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => void finishQuiz()}
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-sm font-semibold text-slate-100"
            >
              Yes
            </button>
            <button
              type="button"
              onClick={() => setShowFinalConfirm(false)}
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-sm font-semibold text-slate-100"
            >
              Go Back
            </button>
          </div>
        </Modal>
      )}

      {/* ── Modal: exit confirm ── */}
      {showFSExitModal && (
        <Modal>
          <h2 className="text-center text-lg font-semibold text-slate-100">
            Leave this module?
          </h2>
          <p className="mt-1 text-center text-xs text-slate-400">
            Your progress is saved — resume anytime within 2 hours
          </p>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleBackToBuilder}
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-sm font-semibold text-slate-100"
            >
              Back
            </button>
            <button
              type="button"
              onClick={handleFSContinue}
              className="rounded-xl border border-transparent bg-accent px-4 py-3 text-sm font-bold text-accent-ink"
            >
              Continue
            </button>
          </div>
        </Modal>
      )}

      {/* ── Question navigator (legend grid bottom sheet) ── */}
      {isReadOnly ? (
        <ReadOnlyNavigator
          open={navigatorOpen}
          onClose={() => setNavigatorOpen(false)}
          meta={readOnlyMeta}
          currentIndex={index}
          onJump={goTo}
          filter={readOnlyFilter}
          onFilterChange={setReadOnlyFilter}
          hideOption={hideOption}
          onToggleHideOption={() => setHideOption((v) => !v)}
        />
      ) : (
        <QuestionNavigator
          open={navigatorOpen}
          onClose={() => setNavigatorOpen(false)}
          total={pool.length}
          currentIndex={index}
          statuses={navStatuses}
          onJump={goTo}
          guessedIndices={isSolveLink ? undefined : navGuessedIndices}
          onFinalSubmit={isSolveLink ? undefined : () => { setNavigatorOpen(false); requestFinalSubmit(); }}
          finalSubmitLabel="FINAL SUBMIT"
        />
      )}

      {/* ── Ask AI (per-app picker bottom sheet) ── */}
      <AskAiSheet
        open={askAiOpen}
        onClose={() => setAskAiOpen(false)}
        question={question ?? null}
        shareTitle="Share with AI • mediceTaMol"
        onFeedback={showFeedback}
        imageFile={askAiImageFile}
      />

      {/* ── Fixed bottom navigation ── */}
      {showBottomBar && (
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-900 bg-page-deep/95 px-1.5 py-2 backdrop-blur sm:px-2">
        <div className="mx-auto flex max-w-4xl items-stretch gap-2">
        {isReadOnly ? (
          // Read-only attempted-state view: just browse, nothing to submit or mark.
          // PREV/NEXT move within the active filter's subset (see readOnlyVisibleIndices).
          <>
            <button
              type="button"
              onClick={previous}
              disabled={readOnlyVisibleIndices.indexOf(index) <= 0}
              className={`flex-1 ${actionClass} disabled:cursor-not-allowed disabled:opacity-40`}
              aria-label="Previous question"
            >
              <span className="flex items-center justify-center gap-2">
                <ChevronLeft size={18} />
                PREV
              </span>
            </button>
            <button
              type="button"
              onClick={next}
              disabled={readOnlyVisibleIndices.indexOf(index) >= readOnlyVisibleIndices.length - 1}
              className={`flex-1 ${actionClass} disabled:cursor-not-allowed disabled:opacity-40`}
              aria-label="Next question"
            >
              <span className="flex items-center justify-center gap-2">
                NEXT
                <ChevronRight size={18} />
              </span>
            </button>
          </>
        ) : (
          <>

          {/* Mark-for-review square: far left, every layout variant except solve-links */}
          {!isSolveLink && isQuizMode && (
            <button
              type="button"
              onClick={toggleReview}
              className={`w-12 shrink-0 rounded-xl border px-2 ${
                question && reviewMarked.has(question.id)
                  ? "border-violet-600 bg-violet-900/40 text-violet-300"
                  : "border-slate-700 bg-slate-800 text-slate-400"
              }`}
              aria-label={question && reviewMarked.has(question.id) ? "Unmark for review" : "Mark for review"}
              aria-pressed={Boolean(question && reviewMarked.has(question.id))}
            >
              <Flag
                className="mx-auto"
                size={20}
                strokeWidth={1.8}
                fill={question && reviewMarked.has(question.id) ? "currentColor" : "none"}
              />
            </button>
          )}

          {isQuizMode ? (
            // Quiz mode: always PREVIOUS | NEXT (or FINAL SUBMIT at last)
            <>
              <button
                type="button"
                onClick={previous}
                disabled={index === 0}
                className={`flex-1 ${actionClass} disabled:cursor-not-allowed disabled:opacity-40`}
                aria-label="Previous question"
              >
                <span className="flex items-center justify-center gap-2">
                  <ChevronLeft size={18} />
                  PREV
                </span>
              </button>

              {index < pool.length - 1 ? (
                <button
                  type="button"
                  onClick={next}
                  className={`flex-1 ${actionClass}`}
                >
                  <span className="flex items-center justify-center gap-2">
                    NEXT
                    <ChevronRight size={18} />
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={requestFinalSubmit}
                  className={`flex-1 ${actionClass} px-2 sm:px-4`}
                >
                  <span className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                    <ClipboardCheck size={20} strokeWidth={2.1} className="shrink-0" />
                    {isCustom ? "SUBMIT" : "FINAL SUBMIT"}
                  </span>
                </button>
              )}
            </>
          ) : isSolveLink && index === 0 ? (
            // Solve link: first question answered → single full-width SOLVE MORE
            <button
              type="button"
              onClick={next}
              className={`w-full ${solveMoreClass}`}
            >
              <span className="flex items-center justify-center gap-2">
                SOLVE MORE
                <ChevronRight size={18} />
              </span>
            </button>
          ) : index < pool.length - 1 ? (
            // Guide/direct: submitted, not last question
            <>
              <button
                type="button"
                onClick={previous}
                disabled={index === 0}
                className={`flex-1 ${actionClass} disabled:cursor-not-allowed`}
                aria-label="Previous question"
              >
                <span className="flex items-center justify-center gap-2">
                  <ChevronLeft size={18} />
                  PREV
                </span>
              </button>

              <button
                type="button"
                onClick={next}
                className={`flex-1 ${actionClass}`}
              >
                <span className="flex items-center justify-center gap-2">
                  NEXT
                  <ChevronRight size={18} />
                </span>
              </button>

              {/* Early exit button (non-last question) */}
              <button
                type="button"
                onClick={() => setShowEarlyConfirm(true)}
                className={`w-14 shrink-0 ${actionClass} px-2`}
                aria-label="Final submit"
              >
                <ClipboardCheck className="mx-auto" size={22} strokeWidth={2.1} />
              </button>
            </>
          ) : (
            // Guide/direct: submitted, last question → FINAL SUBMIT (no modal if all answered)
            <>
              <button
                type="button"
                onClick={previous}
                className={`flex-1 ${actionClass}`}
                aria-label="Previous question"
              >
                <span className="flex items-center justify-center gap-2">
                  <ChevronLeft size={18} />
                  PREV
                </span>
              </button>

              <button
                type="button"
                onClick={requestFinalSubmit}
                className={`flex-1 ${actionClass} px-2 sm:px-4`}
              >
                <span className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                  <ClipboardCheck size={20} strokeWidth={2.1} className="shrink-0" />
                  {isCustom ? "SUBMIT" : "FINAL SUBMIT"}
                </span>
              </button>
            </>
          )}
          </>
        )}
        </div>
      </div>
      )}

      {showSoftAuthPrompt && (
        <AuthPromptModal
          variant="soft"
          reason="Keep your progress safe"
          onSignedIn={() => setShowSoftAuthPrompt(false)}
          onDismiss={() => setShowSoftAuthPrompt(false)}
        />
      )}
    </main>
  );
}