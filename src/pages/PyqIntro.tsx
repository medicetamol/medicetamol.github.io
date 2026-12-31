import { ChevronLeft } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import AuthPromptModal from "../components/AuthPromptModal";
import { duration, formatMarks, getPaper, paperTitle, type Paper } from "../data/pyq";
import { getByIds } from "../data/loader";
import { useAuth } from "../lib/AuthContext";
import { attemptsOf, pullAttempts, writeLocal, type Attempt } from "../lib/pyqStore";

export default function PyqIntro() {
  const { paperId = "" } = useParams();
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const [paper, setPaper] = useState<Paper | null>(null);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<"full" | "parts">("full");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [askSignIn, setAskSignIn] = useState(false);
  const [checked, setChecked] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    getPaper(paperId).then(setPaper).catch(() => setFailed(true));
  }, [paperId]);
  useEffect(load, [load]);

  // an unfinished attempt made on another device must be seen before a new one can start
  useEffect(() => {
    if (!user) return;
    setChecked(false);
    pullAttempts(user.uid).catch(() => {}).finally(() => setChecked(true));
  }, [user?.uid]);

  if (failed) {
    return (
      <main className="mx-auto max-w-md px-4 py-16 text-center">
        <p className="text-sm text-slate-300">Couldn’t load this paper. Check your connection.</p>
        <button type="button" onClick={load} className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink">Retry</button>
      </main>
    );
  }
  if (!paper) return <main aria-busy="true" className="mx-auto mt-10 h-60 max-w-2xl animate-pulse rounded-2xl bg-slate-900/60" />;

  const attempts = user ? attemptsOf(user.uid, paper.id) : [];
  const open = attempts[0] && attempts[0].state !== "done" ? attempts[0] : null;
  const seconds = paper.sections.reduce((s, x) => s + x.seconds, 0);
  const sectional = paper.sections.length > 1;
  const chosen = paper.parts === "two" ? "parts" : paper.parts === "one" ? "full" : mode;

  async function start() {
    if (!user) { setAskSignIn(true); return; }
    if (!paper || paper.hidden || busy) return;
    setBusy(true);
    setError("");
    try {
      // the exam opens only once its first block is here
      await getByIds(paper.sections[0].ids.slice(0, 10));
      const now = new Date().toISOString();
      const attempt: Attempt = {
        id: `${paper.id}_${Date.now().toString(36)}`, uid: user.uid,
        paper: paper.id, exam: paper.exam, version: paper.version, attempt: attempts.length + 1, mode: chosen, state: "active",
        answers: "s".repeat(paper.total), review: [], guess: [],
        section: 0, left: paper.sections[0].seconds, index: 0,
        timeTaken: 0, score: 0, correct: 0, wrong: 0, part1: null,
        startedAt: now, finishedAt: null, updatedAt: Date.now(),
        layout: paper.sections, marking: paper.marking, dirty: true,
      };
      writeLocal(attempt);
      navigate(`/pyq-papers/${paper.id}/exam`);
    } catch {
      setError("Couldn’t start the paper. Check your connection and try again.");
      setBusy(false);
    }
  }

  const rules = [
    sectional
      ? `${paper.sections.length} sections, each with its own timer. A section cannot be ended early, and once its time is over you cannot go back.`
      : "One timer for the whole paper. You can submit at any time.",
    `+${formatMarks(paper.marking.correct)} for a correct answer, ${paper.marking.wrong ? formatMarks(paper.marking.wrong) : "no negative marking"}${paper.marking.wrong ? " for a wrong one" : ""}.`,
    "Leaving or closing the app pauses the timer and saves your progress.",
  ];

  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <Link to="/pyq-papers" className="mb-6 inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-slate-200">
        <ChevronLeft size={16} /> PYQ Papers
      </Link>
      <h1 className="text-2xl font-bold">{paperTitle(paper)}</h1>
      <p className="mt-1 text-sm text-slate-400">{paper.total} questions · {duration(seconds)} · {formatMarks(paper.total * paper.marking.correct)} marks</p>

      {sectional && (
        <ul className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {paper.sections.map((s) => (
            <li key={s.name} className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <p className="text-xs font-semibold text-slate-200">Section {s.name}</p>
              <p className="mt-0.5 text-xs text-slate-400">{s.ids.length} Q · {duration(s.seconds)}</p>
            </li>
          ))}
        </ul>
      )}
      <ul className="mt-5 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-300">
        {rules.map((r) => <li key={r}>{r}</li>)}
      </ul>

      {!open && !paper.hidden && paper.parts !== "one" && (
        <fieldset className="mt-6">
          <legend className="text-sm font-bold">How will you solve it?</legend>
          {paper.parts === "choice" ? (
            <div className="mt-2 grid grid-cols-2 gap-2">
              {([["full", "Full", "All at once"], ["parts", "2 parts", "Take a break between"]] as const).map(([id, name, note]) => (
                <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}
                  className={`rounded-xl border p-3 text-left ${mode === id ? "border-accent bg-accent-soft" : "border-slate-800"}`}>
                  <span className="block text-sm font-semibold">{name}</span>
                  <span className="mt-0.5 block text-xs text-slate-400">{note}</span>
                </button>
              ))}
            </div>
          ) : <p className="mt-1 text-sm text-slate-400">This exam is held in 2 parts.</p>}
          <p className="mt-2 text-xs text-slate-500">This can’t be changed after you start.</p>
        </fieldset>
      )}

      {error && <p className="mt-4 text-sm text-red-400">{error}</p>}
      {open ? (
        <Link to={`/pyq-papers/${paper.id}/${open.state === "active" ? "exam" : "result"}`}
          className="mt-7 block w-full rounded-xl bg-accent px-4 py-3.5 text-center text-sm font-bold text-accent-ink">
          {open.state === "active" ? "Resume" : "View part 1 result"}
        </Link>
      ) : paper.hidden ? (
        <p className="mt-7 rounded-xl border border-slate-800 px-4 py-3 text-center text-sm text-slate-400">This paper isn’t available for new attempts right now.</p>
      ) : (
        <button type="button" onClick={start} disabled={busy || loading || (Boolean(user) && !checked)}
          className="mt-7 w-full rounded-xl bg-accent px-4 py-3.5 text-sm font-bold text-accent-ink disabled:opacity-60">
          {busy ? "Loading…" : user || loading ? "Start paper" : "Sign in to start"}
        </button>
      )}

      {askSignIn && (
        <AuthPromptModal variant="soft" reason="Sign in to take full papers"
          onSignedIn={() => setAskSignIn(false)} onDismiss={() => setAskSignIn(false)} />
      )}
    </main>
  );
}
