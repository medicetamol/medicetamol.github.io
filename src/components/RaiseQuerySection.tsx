import { Flag, MessageSquareText } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useQueryDot } from "../lib/queryDot";

// Settings card: two buttons only. The list lives on /queries, so Settings makes no request for it.
export default function RaiseQuerySection() {
  const navigate = useNavigate();
  const dot = useQueryDot();
  return (
    <section className="mt-4 rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="flex items-start gap-3">
        <Flag size={18} className="mt-0.5 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-slate-200">Raise a Query</h2>
          <p className="mt-1 text-xs leading-5 text-slate-400">Found a mistake in a question or explanation? Tell us and we'll check it.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={() => navigate("/report")} className="rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink hover:brightness-110">
              Raise a Query
            </button>
            <button
              type="button"
              onClick={() => navigate("/queries")}
              className="relative inline-flex items-center gap-2 rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-800"
            >
              <MessageSquareText size={15} /> Raised queries
              {dot && <span aria-label="New update" className="h-2 w-2 rounded-full bg-rose-500" />}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
