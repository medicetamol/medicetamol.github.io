import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { EXAM_ORDER, comparePapers, formatMarks, getPaper, getPapers, paperTitle, summaryOf, type PaperInfo } from "../data/pyq";
import { useAuth } from "../lib/AuthContext";
import { attemptsOf, pullAttempts, pushDirtyAttempts, type Attempt } from "../lib/pyqStore";
import { friendly } from "../lib/messages";

function status(p: PaperInfo, a: Attempt | undefined): { text: string; to: string; tone: string } {
  const base = `/pyq-papers/${p.id}`;
  if (!a) return { text: "Not started", to: base, tone: "text-slate-500" };
  if (a.state === "active") return { text: "In progress · Resume", to: `${base}/exam`, tone: "text-amber-300" };
  if (a.state === "break") return { text: "Part 2 pending", to: `${base}/result`, tone: "text-amber-300" };
  return { text: `Completed · ${formatMarks(a.score)}`, to: `${base}/result`, tone: "text-emerald-400" };
}

export default function PyqPapers() {
  const { user } = useAuth();
  const [papers, setPapers] = useState<PaperInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [, setSynced] = useState(0);
  /** papers no longer listed that this user has attempted */
  const [kept, setKept] = useState<PaperInfo[]>([]);

  const load = useCallback(() => {
    setFailed(false);
    getPapers().then(setPapers).catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  useEffect(() => {
    if (!user) return;
    pushDirtyAttempts(user.uid).catch(() => {});
    pullAttempts(user.uid).then(() => setSynced((n) => n + 1)).catch((err) => console.error("Could not fetch attempts", err));
  }, [user?.uid]);

  const attempts = user ? attemptsOf(user.uid) : [];

  const unlisted = papers ? [...new Set(attempts.map((a) => a.paper))].filter((id) => !papers.some((p) => p.id === id)).join(",") : "";
  useEffect(() => {
    setKept([]);
    if (!unlisted) return;
    let cancelled = false;
    Promise.all(unlisted.split(",").map((id) => getPaper(id).then(summaryOf).catch(() => null)))
      .then((found) => { if (!cancelled) setKept(found.filter((p): p is PaperInfo => p !== null)); });
    return () => { cancelled = true; };
  }, [unlisted]);

  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <Link to="/" className="mb-6 inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-slate-200">
        <ChevronLeft size={16} /> Home
      </Link>
      <h1 className="text-3xl font-bold tracking-tight">PYQ Papers</h1>
      <p className="mt-2 text-sm text-slate-400">Full previous year papers, timed like the real exam.</p>

      {failed && (
        <div className="mt-8 text-center">
          <p className="text-sm text-slate-300">{friendly()}</p>
          <button type="button" onClick={load} className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink">Retry</button>
        </div>
      )}
      {!papers && !failed && <div aria-busy="true" className="mt-8 h-40 animate-pulse rounded-2xl bg-slate-900/60" />}

      {papers && EXAM_ORDER.map((exam) => {
        const list = [...papers, ...kept.filter((k) => !papers.some((p) => p.id === k.id))].filter((p) => p.exam === exam.id).sort(comparePapers);
        return (
          <section key={exam.id} className="mt-7">
            <h2 className="mb-2 text-base font-bold">{exam.name}</h2>
            {!list.length && <p className="rounded-xl border border-dashed border-slate-800 px-4 py-3 text-sm text-slate-500">Coming soon</p>}
            <div className="space-y-2">
              {list.map((p) => {
                const s = status(p, attempts.find((a) => a.paper === p.id));
                return (
                  <Link key={p.id} to={s.to} className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3.5 hover:border-accent/40">
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-100">{paperTitle(p)}</span>
                      <span className="mt-1 block text-xs text-slate-400">{p.total} questions · <span className={s.tone}>{s.text}</span></span>
                    </span>
                    <ChevronRight size={18} className="shrink-0 text-slate-600" />
                  </Link>
                );
              })}
            </div>
          </section>
        );
      })}
    </main>
  );
}
