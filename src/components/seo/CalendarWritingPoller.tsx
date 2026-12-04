"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

type WritingEntry = { id: string; title: string; step: string | null; startedAt: string | null };

const STEP_LABEL: Record<string, string> = {
  ground: "Grounding context",
  draft: "Editorial crew drafting",
  validate: "Validating MDX & links",
  save: "Handing off to CMS",
};

function fmtElapsed(iso: string | null, nowMs: number): string | null {
  if (!iso) return null;
  const sec = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

/**
 * Polls `/api/admin/seo/calendar/status` every 10s while at least one item is actively being written by the Editorial
 * Crew, showing live step progress and refreshing the page automatically as soon as any item finishes or fails.
 */
export function CalendarWritingPoller({ items }: { items: WritingEntry[] }) {
  const router = useRouter();
  const [live, setLive] = useState<Map<string, { step: string | null; startedAt: string | null }>>(() => new Map());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const idsKey = useMemo(() => items.map((i) => i.id).sort().join(","), [items]);

  useEffect(() => {
    if (!idsKey) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch(`/api/admin/seo/calendar/status?ids=${encodeURIComponent(idsKey)}`, { cache: "no-store" });
        if (!res.ok || !active) return;
        const data = (await res.json()) as { items?: { id: string; draft: string; runStep: string | null; runStartedAt: string | null }[] };
        const rows = data.items ?? [];
        const finished = rows.some((r) => r.draft !== "writing");
        setLive((prev) => {
          const next = new Map(prev);
          for (const r of rows) next.set(r.id, { step: r.runStep, startedAt: r.runStartedAt });
          return next;
        });
        setNowMs(Date.now());
        if (finished && active) router.refresh();
      } catch {
        // Silent retry on next tick.
      }
    };
    const interval = window.setInterval(poll, 10_000);
    const clock = window.setInterval(() => setNowMs(Date.now()), 5_000);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.clearInterval(clock);
    };
  }, [idsKey, router]);

  if (!items.length) return null;

  return (
    <div role="status" className="mb-4 rounded-md border border-violet-300 bg-violet-50 px-3 py-2 text-sm text-violet-950 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-100">
      <p className="font-medium">
        SEO agent is writing {items.length} draft{items.length === 1 ? "" : "s"} — checking every 10s and refreshing automatically:
      </p>
      <ul className="mt-1 space-y-0.5 text-xs">
        {items.map((i) => {
          const cur = live.get(i.id);
          const rawStep = cur?.step ?? i.step;
          const step = rawStep ? (STEP_LABEL[rawStep] ?? rawStep) : "Running";
          const elapsed = fmtElapsed(cur?.startedAt ?? i.startedAt, nowMs);
          return (
            <li key={i.id}>
              <button
                type="button"
                className="font-medium underline"
                onClick={() => {
                  // The item may be on another phase tab (Scheduled is the landing tab): open it under All.
                  if (!document.getElementById(`item-${i.id}`)) return router.push(`/admin/calendar?phase=all#item-${i.id}`);
                  window.dispatchEvent(new CustomEvent("calendar:open-item", { detail: { id: i.id } }));
                }}
              >
                {i.title}
              </button>{" "}
              · {step}
              {elapsed ? ` (${elapsed})` : ""}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
