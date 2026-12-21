import { Bell } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../lib/AuthContext";
import { ADMIN_BASE, QUERY_CATEGORIES, fetchSummary, roleOncePerSession, timeAgo } from "../lib/queries";
import type { BellSummary } from "../lib/queries";

const HOUR = 3600e3;
const MIN_GAP = 30e3; // a site open and a tab return right after each other count as one check
// The hourly timer is silent between 02:00 and 10:00 device-local time. Opening the site or returning to the tab always checks.
const quietHours = () => {
  const h = new Date().getHours();
  return h >= 2 && h < 10;
};

// Header bell: admins only. Ordinary users cost one /api/me per tab session and never poll.
export default function AdminBell() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const location = useLocation();
  const [isAdmin, setIsAdmin] = useState(false);
  const [summary, setSummary] = useState<BellSummary | null>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastRun = useRef(0);
  const busy = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async (force: boolean) => {
    if (busy.current || (!force && Date.now() - lastRun.current < MIN_GAP)) return;
    busy.current = true;
    lastRun.current = Date.now();
    try {
      setSummary(await fetchSummary());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
    }
  }, []);

  // role: once per session
  useEffect(() => {
    setIsAdmin(false);
    setSummary(null);
    setOpen(false);
    if (!uid) return;
    let cancelled = false;
    roleOncePerSession(uid)
      .then((role) => {
        if (!cancelled) setIsAdmin(role === "admin" || role === "superadmin");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [uid]);

  // admins: check now, on every return to the tab, and hourly while the tab stays open
  useEffect(() => {
    if (!isAdmin) return;
    void refresh(true);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || quietHours()) return;
      void refresh(true);
    }, HOUR);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [isAdmin, refresh]);

  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!isAdmin) return null;
  const pending = summary?.by_status.pending ?? 0;
  const items = summary?.items ?? [];

  return (
    <div ref={wrap} className="sm:relative">
      <button
        type="button"
        aria-label={pending ? `${pending} pending queries` : "Queries"}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          void refresh(false);
        }}
        className="relative rounded-lg p-2 text-slate-300 hover:bg-slate-900"
      >
        <Bell size={20} />
        {pending > 0 && (
          <span className="absolute right-0 top-0 grid h-4 min-w-[16px] place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-none text-white">
            {pending > 99 ? "99+" : pending}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Open queries"
          className="absolute inset-x-3 top-full z-50 mt-2 max-h-[70vh] overflow-y-auto rounded-2xl border border-slate-800 bg-page p-3 shadow-2xl sm:inset-x-auto sm:right-0 sm:w-96"
        >
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm font-bold text-slate-100">Open queries{summary ? ` (${summary.open})` : ""}</p>
            <a href={ADMIN_BASE} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-accent-text">
              Admin panel
            </a>
          </div>

          {!summary && !failed && <p className="py-4 text-center text-xs text-slate-500">Loading…</p>}
          {failed && <p className="py-2 text-center text-xs text-red-400">Couldn't load queries.</p>}
          {summary && items.length === 0 && <p className="py-4 text-center text-xs text-slate-500">Nothing waiting. All caught up.</p>}

          {QUERY_CATEGORIES.map((cat) => {
            const list = items.filter((i) => i.category === cat.value);
            if (!list.length) return null;
            return (
              <section key={cat.value} className="mt-3 first:mt-0">
                <h3 className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  {cat.label} · {summary?.by_category[cat.value] ?? list.length}
                </h3>
                <ul className="space-y-2">
                  {list.map((i) => (
                    <li key={i.id} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <Link to={`/solve/${i.question_id}`} className="font-mono text-sm font-semibold text-accent-text">
                          {i.question_id}
                        </Link>
                        <span className="text-[11px] text-slate-500">{timeAgo(i.created_at)}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 break-words text-xs leading-5 text-slate-300">{i.description}</p>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-[11px] text-slate-500">
                          {i.user_name || "A user"}
                          {i.status === "in_progress" ? " · in progress" : ""}
                        </span>
                        <a
                          href={`${ADMIN_BASE}/?query=${encodeURIComponent(i.id)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:brightness-110"
                        >
                          Resolve
                        </a>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {summary && summary.open > items.length && <p className="mt-3 text-center text-[11px] text-slate-500">Showing the latest {items.length}. The rest are in the admin panel.</p>}
        </div>
      )}
    </div>
  );
}
