import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { answerKey, duration, formatMarks, getPaper, grade, paperTitle, subjectOfId, type Paper } from "../data/pyq";
import { useAuth } from "../lib/AuthContext";
import { getAllBookmarks } from "../lib/db";
import { attemptsOf, pullAttempts, pushInBackground, writeLocal, type Attempt } from "../lib/pyqStore";
import { DonutChart } from "./Result";
import { friendly } from "../lib/messages";

const card = "rounded-2xl border border-slate-800 bg-slate-900/60 p-5";
const main = "w-full rounded-xl bg-accent px-4 py-3.5 text-center text-sm font-bold text-accent-ink";
const plain = "w-full rounded-xl border border-slate-700 px-4 py-3 text-center text-sm font-semibold";

export default function PyqResult() {
  const { paperId = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const [paper, setPaper] = useState<Paper | null>(null);
  const [synced, setSynced] = useState(false);
  const [key, setKey] = useState<{ of: string; map: Map<string, number> } | null>(null);
  const [keyFailed, setKeyFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [bookmarks, setBookmarks] = useState<Set<string>>(new Set());

  useEffect(() => { getAllBookmarks().then((b) => setBookmarks(new Set(b.map((x) => x.qid)))).catch(() => {}); }, []);
  useEffect(() => {
    if (!user) return;
    pullAttempts(user.uid).catch(() => {}).finally(() => setSynced(true));
  }, [user?.uid]);
  useEffect(() => { getPaper(paperId).then(setPaper).catch(() => {}); }, [paperId, retry]);

  // an attempt still being solved has no result yet
  const attempts = user ? attemptsOf(user.uid, paperId).filter((a) => a.state !== "active") : [];
  const attempt: Attempt | undefined = attempts.find((a) => a.id === search.get("a")) ?? attempts[0];

  // made on an older version and not kept on this device (another phone): ask for that version
  const [old, setOld] = useState<Paper | null>(null);
  const wanted = paper && attempt && !attempt.layout && paper.version !== attempt.version ? attempt.version : 0;
  useEffect(() => {
    setOld(null);
    if (wanted) getPaper(paperId, wanted).then(setOld).catch(() => {});
  }, [paperId, wanted]);
  const asSolved = old && attempt && old.version === attempt.version ? old : paper;

  // the questions as they were: kept on this device, or the paper in the version it was solved
  // (part 2 still to be solved: the paper as it is now will do, as long as the positions line up)
  const layout = attempt?.layout ?? (asSolved && attempt && (asSolved.version === attempt.version || attempt.state === "break") && asSolved.total === attempt.answers.length ? asSolved.sections : null);
  const marking = attempt?.marking ?? asSolved?.marking;
  const ids = layout?.flatMap((s) => s.ids) ?? [];
  const half = layout ? layout.length / 2 : 0;
  const partEnd = layout ? layout.slice(0, half).reduce((n, s) => n + s.ids.length, 0) : 0;
  const scope = attempt?.state === "break" ? partEnd : ids.length;
  const keyId = attempt && layout ? `${attempt.id}:${attempt.state}` : "";

  useEffect(() => {
    if (!keyId || !attempt) return;
    let cancelled = false;
    setKeyFailed(false);
    answerKey(ids.slice(0, scope).filter((_, i) => attempt.answers[i] !== "s"))
      .then((map) => { if (!cancelled) setKey({ of: keyId, map }); })
      .catch(() => { if (!cancelled) setKeyFailed(true); });
    return () => { cancelled = true; };
  }, [keyId, retry]);

  const startPart2 = useCallback(() => {
    if (!attempt?.layout && !layout) return;
    const next: Attempt = { ...attempt!, layout: layout!, marking, state: "active", updatedAt: Date.now(), dirty: true };
    writeLocal(next);
    pushInBackground(next.id);
    navigate(`/pyq-papers/${paperId}/exam`);
  }, [attempt, layout, marking]);

  if (loading || (user && !attempt && !synced)) return <main aria-busy="true" className="mx-auto mt-10 h-60 max-w-2xl animate-pulse rounded-2xl bg-slate-900/60" />;
  if (!attempt) {
    return (
      <main className="mx-auto max-w-md px-4 py-16 text-center">
        <p className="text-sm text-slate-300">No result for this paper yet.</p>
        <Link to={`/pyq-papers/${paperId}`} className="mt-4 inline-block rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink">Open paper</Link>
      </main>
    );
  }

  const ready = key && key.of === keyId && marking ? key.map : null;
  const live = ready ? grade(ids, attempt.answers, ready, marking!, 0, scope) : null;
  const shown = live ?? attempt;
  const keyUpdated = live !== null && (live.score !== attempt.score || live.correct !== attempt.correct);
  const total = attempt.state === "break" ? scope || attempt.answers.length / 2 : attempt.answers.length;
  const skipped = total - shown.correct - shown.wrong;
  const accuracy = shown.correct + shown.wrong ? Math.round((shown.correct / (shown.correct + shown.wrong)) * 100) : 0;
  const maxMarks = marking ? total * marking.correct : null;

  const scopeIds = ids.slice(0, scope);
  const picked = (i: number) => (attempt.answers[i] === "s" ? null : Number(attempt.answers[i]));
  const positions = scopeIds.map((_, i) => i);
  const review = (list: number[]) => {
    if (!list.length) return;
    const chosen = list.map((i) => ids[i]);
    navigate(`/quiz/${attempt.exam}/custom?source=custom&readonly=1&ids=${chosen.join(",")}`, {
      state: {
        answers: list.map(picked),
        reviewedQids: list.filter((i) => attempt.review.includes(i + 1)).map((i) => ids[i]),
        guessedQids: list.filter((i) => attempt.guess.includes(i + 1)).map((i) => ids[i]),
        bookmarkedQids: chosen.filter((id) => bookmarks.has(id)),
      },
    });
  };

  const filters: [string, number[]][] = [
    ["Incorrect", ready ? positions.filter((i) => picked(i) !== null && picked(i) !== ready.get(ids[i])) : []],
    ["Marked for review", positions.filter((i) => attempt.review.includes(i + 1))],
    ["Guessed", positions.filter((i) => attempt.guess.includes(i + 1))],
    ["Bookmarked", positions.filter((i) => bookmarks.has(ids[i]))],
  ];

  const subjects = new Map<string, number[]>();
  positions.forEach((i) => {
    const name = subjectOfId(ids[i])?.name ?? "Other";
    subjects.set(name, [...(subjects.get(name) ?? []), i]);
  });

  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <Link to="/pyq-papers" className="mb-5 inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-slate-200">
        <ChevronLeft size={16} /> PYQ Papers
      </Link>

      <div className="rounded-3xl border border-slate-800 bg-slate-900/60 p-6">
        <p className="text-xs uppercase tracking-wider text-slate-400">{attempt.state === "break" ? "Part 1 summary" : "Summary"} · Attempt {attempt.attempt}</p>
        <h1 className="mt-1 text-lg font-bold">{paper ? paperTitle(paper) : paperId}</h1>
        <div className="mt-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-3xl font-bold">{formatMarks(shown.score)}{maxMarks !== null && <span className="text-base text-slate-500"> / {formatMarks(maxMarks)}</span>}</p>
            <p className="mt-1 text-sm text-slate-400">{accuracy}% accuracy · {duration(attempt.timeTaken)}</p>
          </div>
          <DonutChart correct={shown.correct} incorrect={shown.wrong} skipped={skipped} />
        </div>
        <div className="mt-5 grid grid-cols-3 gap-2">
          {([["Correct", shown.correct, "text-emerald-400"], ["Incorrect", shown.wrong, "text-red-400"], ["Skipped", skipped, "text-slate-400"]] as const).map(([label, value, color]) => (
            <div key={label} className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <p className="text-xs text-slate-400">{label}</p>
              <p className={`mt-1 text-lg font-bold ${color}`}>{value}</p>
            </div>
          ))}
        </div>
        {keyUpdated && <p className="mt-3 text-xs text-amber-300">Answer key updated: the score was {formatMarks(attempt.score)} when you submitted.</p>}
        {paper && paper.version !== attempt.version && <p className="mt-3 text-xs text-slate-400">The paper has been updated since this attempt.{layout ? "" : " The saved score is shown."}</p>}
      </div>

      <div className="mt-4 space-y-2">
        {attempt.state === "break" && <button type="button" className={main} onClick={startPart2} disabled={!layout}>Start part 2</button>}
        {layout && <button type="button" className={attempt.state === "break" ? plain : main} onClick={() => review(positions)}>See Explanations</button>}
        {attempt.state === "done" && !paper?.hidden && <Link to={`/pyq-papers/${paperId}`} className={`block ${plain}`}>Reattempt</Link>}
      </div>
      {keyFailed && (
        <p className="mt-3 text-center text-xs text-slate-400">{friendly()} <button type="button" className="font-semibold text-accent-text" onClick={() => setRetry((n) => n + 1)}>Retry</button></p>
      )}

      {layout && (
        <>
          <div className="mt-6 grid grid-cols-2 gap-2">
            {filters.map(([label, list]) => (
              <button key={label} type="button" onClick={() => review(list)} disabled={!list.length} className={`${plain} disabled:opacity-40`}>
                {label} ({list.length})
              </button>
            ))}
          </div>
          <h2 className="mb-3 mt-7 text-base font-bold">Subjectwise Analysis</h2>
          <div className="space-y-2">
            {[...subjects].map(([name, list]) => {
              const right = ready ? list.filter((i) => picked(i) !== null && picked(i) === ready.get(ids[i])).length : 0;
              const wrong = ready ? list.filter((i) => picked(i) !== null && picked(i) !== ready.get(ids[i])).length : 0;
              return (
                <button key={name} type="button" onClick={() => review(list)} className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3.5 text-left">
                  <span>
                    <span className="block text-sm font-semibold">{name}</span>
                    <span className="mt-1 block text-xs text-slate-400">
                      {ready ? `${right} Correct · ${wrong} Incorrect · ${list.length - right - wrong} Skipped` : `${list.length} questions`}
                    </span>
                  </span>
                  <ChevronRight size={18} className="shrink-0 text-slate-600" />
                </button>
              );
            })}
          </div>
        </>
      )}

      {attempts.length > 1 && (
        <section className={`mt-7 ${card}`}>
          <h2 className="text-base font-bold">All attempts</h2>
          <ul className="mt-2 divide-y divide-slate-800">
            {attempts.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => { setSearch({ a: a.id }, { replace: true }); window.scrollTo({ top: 0 }); }}
                  className={`flex w-full items-center justify-between py-3 text-sm ${a.id === attempt.id ? "font-bold text-accent-text" : "text-slate-300"}`}>
                  <span>Attempt {a.attempt} · {new Date(a.startedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>
                  <span>{formatMarks(a.score)}{a.state === "break" ? " (part 1)" : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
