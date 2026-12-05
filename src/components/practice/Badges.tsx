import { DIFFICULTY_INFO, type Difficulty } from "@/lib/practice/types";

const TONES: Record<Difficulty, string> = {
  beginner: "bg-slate-100 text-slate-700 ring-slate-600/20 dark:bg-white/5 dark:text-slate-300",
  easy: "bg-success-soft text-success ring-emerald-600/20",
  medium: "bg-warning-soft text-warning ring-amber-600/20",
  hard: "bg-orange-50 text-orange-800 ring-orange-600/20 dark:bg-orange-500/10 dark:text-orange-300",
  expert: "bg-danger-soft text-danger ring-red-600/20",
};

export function DifficultyBadge({ difficulty }: { difficulty: Difficulty }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${TONES[difficulty]}`}>{DIFFICULTY_INFO[difficulty].label}</span>;
}

export function StatusMark({ status }: { status: string | null | undefined }) {
  if (status === "solved") return <span className="text-success" title="Solved independently">✓<span className="sr-only">Solved</span></span>;
  if (status === "solved_assisted") return <span className="text-warning" title="Solved after revealing the solution">◐<span className="sr-only">Solved with solution</span></span>;
  if (status === "attempted") return <span className="text-fg-subtle" title="Attempted">○<span className="sr-only">Attempted</span></span>;
  return <span aria-hidden="true" className="text-transparent">·</span>;
}
