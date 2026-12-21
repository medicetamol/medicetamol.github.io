import { Flag, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/AuthContext";
import { MAX_REOPEN_MESSAGE, categoryLabel, fetchMine, formatWhen, getSeen, hasRaised, markRaised, reopenQuery, timeAgo } from "../lib/queries";
import type { MyQuery, QueryStatus } from "../lib/queries";
import { markQueriesSeen } from "../lib/queryDot";

const STATUS_STYLE: Record<QueryStatus, { label: string; cls: string }> = {
  pending: { label: "Pending", cls: "border-amber-500/50 text-amber-300" },
  in_progress: { label: "In progress", cls: "border-sky-500/50 text-sky-300" },
  resolved: { label: "Resolved", cls: "border-emerald-500/50 text-emerald-300" },
  rejected: { label: "Rejected", cls: "border-red-500/50 text-red-300" },
};

// Settings -> "Raise a Query" + "My queries". Nothing is requested for people who never raised a query on this device
// (they can tap "Check my queries"); opening the list clears the dot on Settings.
export default function RaiseQuerySection() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const uid = user?.uid ?? null;
  const [list, setList] = useState<MyQuery[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prevSeen, setPrevSeen] = useState("");
  const [reopenId, setReopenId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);
  const seenAtOpen = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!uid) return;
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchMine();
      if (seenAtOpen.current === null) seenAtOpen.current = getSeen(uid); // "new" is judged against what was seen before this visit
      setPrevSeen(seenAtOpen.current);
      setList(rows);
      if (rows.length) markRaised(uid);
      markQueriesSeen(uid, rows);
    } catch {
      setError("Couldn't load your queries. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    setList(null);
    setError(null);
    seenAtOpen.current = null;
    if (uid && hasRaised(uid)) void load();
  }, [uid, load]);

  const sendReopen = async (id: string) => {
    if (!message.trim()) {
      setReopenError("Please add a short message.");
      return;
    }
    setBusy(true);
    setReopenError(null);
    try {
      await reopenQuery(id, message.trim());
      setReopenId(null);
      setMessage("");
      await load();
    } catch (e) {
      setReopenError(e instanceof Error ? e.message : "Couldn't reopen the query.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-4 rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="flex items-start gap-3">
        <Flag size={18} className="mt-0.5 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-slate-200">Raise a Query</h2>
          <p className="mt-1 text-xs leading-5 text-slate-400">Found a mistake in a question or explanation? Tell us and we'll check it.</p>
          <button
            type="button"
            onClick={() => navigate("/report")}
            className="mt-4 inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-accent-ink hover:brightness-110"
          >
            Raise a query
          </button>

          {user && (
            <>
              <h3 className="mt-6 text-xs font-bold uppercase tracking-wide text-slate-500">My queries</h3>
              {loading && !list && (
                <p className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                  <Loader2 size={14} className="animate-spin" /> Loading…
                </p>
              )}
              {error && <p className="mt-3 text-xs text-red-400">{error}</p>}
              {!list && !loading && !error && (
                <button type="button" onClick={() => void load()} className="mt-3 rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800">
                  Check my queries
                </button>
              )}
              {list && list.length === 0 && <p className="mt-3 text-xs text-slate-500">You haven't raised any queries yet.</p>}

              <ul className="mt-3 space-y-3">
                {(list ?? []).map((q) => {
                  const st = STATUS_STYLE[q.status];
                  const closed = q.status === "resolved" || q.status === "rejected";
                  const isNew = closed && !!q.resolved_at && q.resolved_at > prevSeen;
                  return (
                    <li key={q.id} className="rounded-2xl border border-slate-800 bg-slate-950/50 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link to={`/solve/${q.question_id}`} className="font-mono text-sm font-semibold text-accent-text">
                          {q.question_id}
                        </Link>
                        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.label}</span>
                        {isNew && <span className="rounded-full bg-rose-500 px-2 py-0.5 text-[10px] font-bold text-white">Updated</span>}
                        <span className="ml-auto text-[11px] text-slate-500">{timeAgo(q.created_at)}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">{categoryLabel(q.category)}</p>
                      <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-5 text-slate-300">{q.description}</p>

                      {closed && (
                        <div className="mt-3 rounded-xl border border-slate-800 bg-slate-900/60 p-2.5">
                          <p className="text-[11px] font-semibold text-slate-400">{q.status === "resolved" ? "Note from the team" : "Reason"}</p>
                          <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-5 text-slate-200">{q.admin_note || (q.status === "resolved" ? "This has been fixed. Thank you!" : "No reason was given.")}</p>
                        </div>
                      )}
                      <p className="mt-2 text-[11px] text-slate-500">
                        Raised {formatWhen(q.created_at)}
                        {closed && q.resolved_at ? ` · ${st.label} ${formatWhen(q.resolved_at)}` : ""}
                        {q.reopen_count ? ` · reopened ${q.reopen_count}×` : ""}
                      </p>

                      {q.can_reopen && reopenId !== q.id && (
                        <button
                          type="button"
                          onClick={() => {
                            setReopenId(q.id);
                            setMessage("");
                            setReopenError(null);
                          }}
                          className="mt-2 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                        >
                          Reopen
                        </button>
                      )}
                      {reopenId === q.id && (
                        <div className="mt-2">
                          <textarea
                            value={message}
                            onChange={(e) => setMessage(e.target.value)}
                            maxLength={MAX_REOPEN_MESSAGE}
                            rows={3}
                            placeholder="Tell us what is still wrong"
                            className="w-full rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
                          />
                          {reopenError && <p className="mt-1 text-xs text-red-400">{reopenError}</p>}
                          <div className="mt-2 flex gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void sendReopen(q.id)}
                              className="rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-accent-ink hover:brightness-110 disabled:opacity-60"
                            >
                              {busy ? "Sending…" : "Reopen query"}
                            </button>
                            <button type="button" onClick={() => setReopenId(null)} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800">
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
