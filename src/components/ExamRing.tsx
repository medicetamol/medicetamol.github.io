import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { EXAMS } from "../constants";
import { useManifest } from "../data/manifestStore";
import type { Exam } from "../types";

const R = 56;
const C = 2 * Math.PI * R;
const GAP = 16; // leaves room for the round line caps
const SHADES = [1, 0.72, 0.5, 0.32]; // strengths of the current theme accent

/** Total PYQs as a ring split by exam. The box has a fixed height, so the page never shifts. */
export default function ExamRing() {
  const manifest = useManifest();
  const [picked, setPicked] = useState<Exam | null>(null);
  const [drawn, setDrawn] = useState(false);

  const items = EXAMS.map((e) => ({
    ...e,
    count: Object.values(manifest[e.id] ?? {}).reduce((sum, s) => sum + s.total, 0)
  }));
  const total = items.reduce((sum, e) => sum + e.count, 0);
  const active = items.find((e) => e.id === picked);

  useEffect(() => {
    const id = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(id);
  }, []);

  if (total === 0) {
    return (
      <div aria-hidden="true" className="relative mt-5 flex h-[184px] animate-pulse items-center gap-4 px-2">
        <div className="h-[132px] w-[132px] shrink-0 rounded-full border-[12px] border-slate-800" />
        <div className="flex-1 space-y-3">
          {EXAMS.map((e) => (
            <div key={e.id} className="h-7 rounded-lg bg-slate-800/60" />
          ))}
        </div>
      </div>
    );
  }

  let start = 0;
  return (
    <section aria-label="PYQ count by exam" className="relative mt-5 flex h-[184px] items-center gap-4 px-2">
      <div className="relative h-[144px] w-[144px] shrink-0">
        <svg viewBox="0 0 144 144" aria-hidden="true" className="h-full w-full -rotate-90">
          <circle cx="72" cy="72" r={R} fill="none" strokeWidth="11" className="stroke-slate-800" />
          {items.map((e, i) => {
            const share = (e.count / total) * C;
            const offset = start;
            start += share;
            if (e.count === 0) return null;
            const on = picked === e.id;
            return (
              <circle
                key={e.id}
                cx="72"
                cy="72"
                r={R}
                fill="none"
                strokeLinecap="round"
                stroke={`rgb(var(--accent-text) / ${!picked ? SHADES[i] : on ? 1 : 0.2})`}
                strokeWidth={on ? 16 : 11}
                strokeDasharray={`${drawn ? Math.max(share - GAP, 0.1) : 0.1} ${C}`}
                strokeDashoffset={-(offset + GAP / 2)}
                className="transition-all duration-700 ease-out motion-reduce:transition-none"
              />
            );
          })}
        </svg>
        <div aria-live="polite" className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-bold tabular-nums leading-none">
            {(active ? active.count : total).toLocaleString()}
          </span>
          <span className="mt-1 text-[10px] text-slate-400">{active ? active.name : "Total PYQs"}</span>
        </div>
      </div>

      <ul className="min-w-0 flex-1">
        {items.map((e, i) => (
          <li key={e.id} className="flex h-10 items-center">
            <button
              type="button"
              aria-pressed={picked === e.id}
              onClick={() => setPicked(picked === e.id ? null : e.id)}
              className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-xs"
            >
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: `rgb(var(--accent-text) / ${SHADES[i]})` }} />
              <span className={`flex-1 truncate font-semibold ${picked === e.id ? "text-accent-text" : "text-slate-200"}`}>{e.name}</span>
              <span className="tabular-nums text-slate-400">{e.count.toLocaleString()}</span>
            </button>
            <Link to={`/pyqs/${e.id}`} aria-label={`Open ${e.name}`} className="grid h-full w-7 place-items-center text-slate-500 hover:text-accent-text">
              <ChevronRight size={14} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
