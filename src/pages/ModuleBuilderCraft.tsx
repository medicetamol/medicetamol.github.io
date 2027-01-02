import { ChevronLeft, Minus, Plus } from "lucide-react";
import { useNavigate, useParams } from 'react-router-dom';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SUBJECTS } from "../constants";
import { getList, pickIds } from "../data/loader";
import { toStubs } from "../data/useLazyPool";
import { refreshManifest, useManifest } from "../data/manifestStore";
import { friendly, PICK_FAILED, SUBJECTS_FAILED } from "../lib/messages";
import { getAllAnswers, getAllBookmarks } from "../lib/db";
import type { QuestionAnswer } from "../types";
import type { Exam, PYQQuestion, StatusFilter } from "../types";
import { loadModuleBuilderState } from "../lib/moduleBuilderState";
import FilterBar from "../components/FilterBar";
import ModuleFooterBar from "../components/ModuleFooterBar";

// ─── Typewriter caption ──────────────────────────────────────────────────────

const CAPTIONS = [
  "Crafting QBank only for you…",
  "Collecting questions from stars, at speed of light…",
  "Just wait a few moments…",
  "We are still on it…",
  "Please wait a little more…",
];

function useTypewriterCaption(active: boolean): string {
  const [text, setText] = useState("");
  const textRef = useRef("");
  const orderRef = useRef<number[]>([]);

  useEffect(() => {
    if (!active) return;

    // Shuffle order once, cycle through it, reshuffle when exhausted
    const nextOrder = () => {
      if (orderRef.current.length === 0) {
        const order = CAPTIONS.map((_, i) => i);
        for (let i = order.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [order[i], order[j]] = [order[j], order[i]];
        }
        orderRef.current = order;
      }
      return orderRef.current.shift()!;
    };

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout>;

    const setTextSafe = (value: string) => {
      textRef.current = value;
      setText(value);
    };

    const typeCaption = (caption: string, onDone: () => void) => {
      let i = 0;
      const tick = () => {
        if (cancelled) return;
        i++;
        setTextSafe(caption.slice(0, i));
        if (i < caption.length) {
          timeoutId = setTimeout(tick, 35);
        } else {
          timeoutId = setTimeout(onDone, 1100);
        }
      };
      tick();
    };

    const eraseCaption = (onDone: () => void) => {
      const erase = () => {
        if (cancelled) return;
        const next = textRef.current.slice(0, -1);
        setTextSafe(next);
        if (next.length > 0) {
          timeoutId = setTimeout(erase, 18);
        } else {
          timeoutId = setTimeout(onDone, 150);
        }
      };
      erase();
    };

    const cycle = () => {
      if (cancelled) return;
      const caption = CAPTIONS[nextOrder()];
      typeCaption(caption, () => {
        if (cancelled) return;
        eraseCaption(cycle);
      });
    };

    cycle();

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [active]);

  return text;
}

// ─── Mode toggle ─────────────────────────────────────────────────────────────

function ModeToggle({
  mode,
  onChange,
  showError,
}: {
  mode: "quiz" | "guide" | null;
  onChange: (mode: "quiz" | "guide") => void;
  showError: boolean;
}) {
  return (
    <div>
      <div
        className={`flex overflow-hidden rounded-xl border bg-slate-950 transition ${
          showError ? "border-red-500 animate-pulse" : "border-slate-800"
        }`}
      >
        {(["guide", "quiz"] as const).map((m) => {
          const active = mode === m;
          return (
            <button
              key={m}
              type="button"
              onClick={() => onChange(m)}
              className={`flex-1 py-3 text-sm font-semibold transition ${
                active ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-300"
              }`}
            >
              {m === "guide" ? "Guide Mode" : "Exam Mode"}
            </button>
          );
        })}
      </div>
      {showError && (
        <p className="mt-2 text-center text-xs font-medium text-red-400">Select a mode first</p>
      )}
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function ModuleBuilderCraft() {
  const { exam } = useParams();
  const navigate = useNavigate();
  const examId = exam as Exam;

  const builderState = useMemo(() => loadModuleBuilderState(examId), [examId]);
  const selectedSubjects = builderState.subjects;

  // Redirect back if nothing was selected (e.g. direct nav / refresh with empty state)
  useEffect(() => {
    if (selectedSubjects.length === 0) {
      navigate(`/module/${examId}`, { replace: true });
    }
  }, [selectedSubjects.length, examId, navigate]);

  // ── Status filter (chosen below). "all" needs no question list at all: the counts come from the
  // manifest and the API picks the random questions itself, so only the final N rows are read. ──
  const [statuses, setStatuses] = useState<StatusFilter[]>(["all"]);
  const needList = !statuses.includes("all");
  const manifest = useManifest();

  // ── Background fetch of the selected subjects' questions (only for Incorrect / Correct / Bookmarked) ──
  const [questionsBySubject, setQuestionsBySubject] = useState<Record<string, PYQQuestion[]>>({});
  const [loadedKey, setLoadedKey] = useState(""); // which selection the loaded lists belong to
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const topicsKey = JSON.stringify(builderState.topicsBySubject);
  const wantedKey = `${examId}|${selectedSubjects.join(",")}|${topicsKey}|${reload}`;

  useEffect(() => {
    if (selectedSubjects.length === 0 || !needList) return;
    let cancelled = false;
    setLoadError("");

    Promise.all(
      selectedSubjects.map(async (subjectId) => {
        const chosen = builderState.topicsBySubject[subjectId] ?? ["all"];
        const list = await getList(examId, subjectId);
        const qs = toStubs(chosen.includes("all") ? list : list.filter((q) => chosen.includes(q.topicId)), examId, subjectId);
        return [subjectId, qs] as const;
      })
    ).then((results) => {
      if (cancelled) return;
      setQuestionsBySubject(Object.fromEntries(results));
      setLoadedKey(wantedKey);
    }).catch((err) => {
      // one missing subject would make the count wrong, so show no count at all
      if (!cancelled) setLoadError(friendly(err, SUBJECTS_FAILED));
    });

    return () => {
      cancelled = true;
    };
  }, [examId, selectedSubjects.join(","), needList, topicsKey, reload]);

  // "All": the counts come from the manifest. A chosen subject missing from it means it never loaded.
  const manifestMissing = !needList && selectedSubjects.some((id) => !manifest[examId]?.[id]);
  const [manifestTried, setManifestTried] = useState(false);
  useEffect(() => {
    if (!manifestMissing) return;
    let cancelled = false;
    setManifestTried(false);
    void refreshManifest(true).finally(() => { if (!cancelled) setManifestTried(true); });
    return () => { cancelled = true; };
  }, [manifestMissing, reload]);

  // ── Progress data (separate, fast source — loads independently of JSON fetch) ──
  const [answers, setAnswers] = useState<Record<string, QuestionAnswer>>({});
  const [bookmarkedQids, setBookmarkedQids] = useState<Set<string>>(new Set());
  const [progressReady, setProgressReady] = useState(false);
  const [progressError, setProgressError] = useState("");

  useEffect(() => {
    setProgressError("");
    Promise.all([getAllAnswers(), getAllBookmarks()]).then(([a, b]) => {
      setAnswers(Object.fromEntries(a.map((x) => [x.qid, x])));
      setBookmarkedQids(new Set(b.map((x) => x.qid)));
      setProgressReady(true);
    }).catch((err) => setProgressError(friendly(err)));
  }, [reload]);

  const countError = needList
    ? loadError || progressError
    : manifestMissing && manifestTried ? friendly(undefined, SUBJECTS_FAILED) : "";
  const dataLoading = !countError && (needList ? loadedKey !== wantedKey || !progressReady : manifestMissing);

  // ── User choices (all available immediately, independent of fetch) ──
  const [mode, setMode] = useState<"quiz" | "guide" | null>("quiz"); // Exam Mode preselected
  const [modeError, setModeError] = useState(false);
  const [questionCount, setQuestionCount] = useState(20);
  const [creating, setCreating] = useState(false);
  const [pickError, setPickError] = useState("");
  useEffect(() => setPickError(""), [statuses, questionCount]);

  const caption = useTypewriterCaption(dataLoading);

  // ── Matching questions (topic filter from Step 1b state, status filter from here) ──
  const allLoaded = useMemo(
    () => Object.values(questionsBySubject).flat(),
    [questionsBySubject]
  );

  const matching = useMemo(() => {
    return allLoaded.filter((q) => {
      const topicsForSubject = builderState.topicsBySubject[q.subjectId] ?? ["all"];
      if (!topicsForSubject.includes("all") && !topicsForSubject.includes(q.topicId)) return false;

      if (statuses.includes("all")) return true;
      const a = answers[q.id];
      return statuses.some((status) => {
        if (status === "incorrect") return a?.incorrect !== undefined;
        if (status === "correct") return a !== undefined && a.incorrect === undefined;
        if (status === "bookmark") return bookmarkedQids.has(q.id);
        return true;
      });
    });
  }, [allLoaded, builderState.topicsBySubject, statuses, answers, bookmarkedQids]);

  // Without a status filter the count comes straight from the manifest.
  const manifestCount = useMemo(
    () =>
      selectedSubjects.reduce((sum, subjectId) => {
        const entry = manifest[examId]?.[subjectId];
        if (!entry) return sum;
        const chosen = builderState.topicsBySubject[subjectId] ?? ["all"];
        if (chosen.includes("all")) return sum + entry.total;
        return sum + chosen.reduce((a, t) => a + (entry.topics[t] ?? 0), 0);
      }, 0),
    [manifest, examId, selectedSubjects, builderState.topicsBySubject]
  );
  const matchingCount = needList ? matching.length : manifestCount;

  const subjectSummary = useMemo(() => {
    const names = selectedSubjects
      .map((id) => SUBJECTS.find((s) => s.id === id)?.name)
      .filter((n): n is string => Boolean(n));
    if (names.length === 0) return "";
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    if (names.length <= 4) return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
    return `${names.slice(0, 3).join(", ")}, and ${names.length - 3} more`;
  }, [selectedSubjects]);

  const handleCreate = async () => {
    if (!mode) {
      setModeError(true);
      window.setTimeout(() => setModeError(false), 1600);
      return;
    }
    if (dataLoading || countError || matchingCount === 0 || creating) return;
    setCreating(true);
    setPickError("");

    let shuffled: PYQQuestion[];
    if (needList) {
      const unique = Array.from(new Map(matching.map((q) => [q.id, q])).values());
      shuffled = [...unique].sort(() => Math.random() - 0.5).slice(0, questionCount);
    } else {
      // Ask the API for N random questions across the chosen subjects/topics (reads only those N rows).
      const selections = selectedSubjects.flatMap((subjectId) => {
        const chosen = builderState.topicsBySubject[subjectId] ?? ["all"];
        return chosen.includes("all") ? [`${examId}:${subjectId}`] : chosen.map((t) => `${examId}:${subjectId}:${t}`);
      });
      let picked: string[];
      try {
        picked = await pickIds(selections, Math.min(questionCount, matchingCount));
      } catch (err) {
        setPickError(friendly(err, PICK_FAILED));
        setCreating(false);
        return;
      }
      if (!picked.length) setPickError(PICK_FAILED);
      shuffled = picked.map((id) => ({ id }) as PYQQuestion); // only the ids are needed here
    }

    if (shuffled.length) {
      const params = new URLSearchParams();
      params.set("source", "custom");
      params.set("mode", mode);
      params.set("ids", shuffled.map((q) => q.id).join(","));
      navigate(`/module/${examId}/solve?${params.toString()}`);
    }
    setCreating(false);
  };

  return (
    <main className="mx-auto max-w-3xl px-4 pb-28 pt-8 sm:px-6">
      <button
        type="button"
        onClick={() => navigate(-1)}
        className="mb-6 inline-flex items-center gap-2 text-sm text-slate-400 hover:text-slate-200"
      >
        <ChevronLeft size={16} /> BACK
      </button>

      <div className="mb-6">
        <h1 className="text-2xl font-bold">Crafting Module</h1>
        {subjectSummary && (
          <p className="mt-1 text-sm text-slate-400">From {subjectSummary}.</p>
        )}
      </div>

      {/* Loading caption */}
      {dataLoading && (
        <div className="mb-6 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3.5 text-center text-sm text-slate-400">
          <span>{caption}</span>
          <span className="ml-0.5 inline-block w-px animate-pulse bg-slate-500 align-middle" style={{ height: "1em" }} />
        </div>
      )}

      {(countError || pickError) && (
        <div role="alert" className="mb-6 rounded-xl border border-slate-700 bg-slate-950/60 px-4 py-3.5 text-center">
          <p className="text-sm text-slate-300">{countError || pickError}</p>
          <button
            type="button"
            onClick={() => (countError ? setReload((n) => n + 1) : void handleCreate())}
            className="mt-3 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink"
          >
            Try again
          </button>
        </div>
      )}

      {/* Choices — available immediately, independent of fetch */}
      <div className="space-y-4">
        <div>
          <p className="mb-2 text-xs text-slate-400">Status</p>
          <FilterBar value={statuses} onChange={setStatuses} />
        </div>

        <div>
          <p className="mb-2 text-xs text-slate-400">Mode</p>
          <ModeToggle mode={mode} onChange={(m) => { setMode(m); setModeError(false); }} showError={modeError} />
        </div>
      </div>

      {/* Bottom bar */}
      <ModuleFooterBar>
        <div className="flex h-11 min-w-[130px] items-center justify-between gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3">
          <button
            type="button"
            onClick={() => setQuestionCount((n) => Math.max(10, n - 10))}
            disabled={questionCount <= 10}
            aria-label="Decrease question count"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <Minus size={16} />
          </button>
          <span className="text-sm font-bold text-slate-100">{questionCount}</span>
          <button
            type="button"
            onClick={() => setQuestionCount((n) => Math.min(180, n + 10))}
            disabled={questionCount >= 180}
            aria-label="Increase question count"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <Plus size={16} />
          </button>
        </div>

        <button
          type="button"
          disabled={dataLoading || Boolean(countError) || matchingCount === 0 || creating}
          onClick={handleCreate}
          className="py-3 flex-1 rounded-xl bg-accent px-5 text-xs font-bold text-accent-ink disabled:cursor-not-allowed disabled:opacity-40"
        >
          {dataLoading
            ? "LOADING…"
            : !countError && matchingCount === 0
              ? "NO QUESTIONS AVAILABLE"
              : "CREATE MODULE"}
        </button>
      </ModuleFooterBar>
    </main>
  );
}
