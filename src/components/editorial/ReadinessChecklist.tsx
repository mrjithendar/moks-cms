"use client";

import { useEffect, useState } from "react";

/**
 * D-192: the seven publication requirements of a calendar post, each ok / waiting / blocked with its reasons, for the
 * button beside it (Publish now, Schedule, Approve & publish). `ChecklistView` draws a checklist the page already has;
 * `ReadinessChecklist` loads it (GET /api/admin/editorial/readiness) and tells the page whether its button is blocked.
 */
export type ChecklistData = {
  mode: "publish" | "schedule" | "publish_now";
  rows: { requirement: number; label: string; state: "ok" | "waiting" | "blocked"; reasons: string[] }[];
  blocked: boolean;
  hint: string | null;
  queues: boolean;
  blockedForEditor: boolean;
};
export type RequestData = { by: string; at: string; mode: "publish_now" | "schedule"; publishAt: string | null; note: string | null } | null;

const MARK = { ok: "✓", waiting: "…", blocked: "✕" } as const;
const WORD = { ok: "ok", waiting: "waiting", blocked: "blocked" } as const;
const TONE = { ok: "text-emerald-700 dark:text-emerald-300", waiting: "text-fg-muted", blocked: "text-red-800 dark:text-red-200" } as const;

export function ChecklistView({ checklist, title, request }: { checklist: ChecklistData; title?: string; request?: RequestData }) {
  const verb = checklist.mode === "schedule" ? "scheduled" : "published";
  return (
    <div className="text-xs">
      <p className="font-medium text-fg">{title ?? (checklist.mode === "schedule" ? "Ready to schedule?" : "Ready to publish now?")}</p>
      <ul className="mt-1 space-y-0.5" aria-label="Publication requirements">
        {checklist.rows.map((r) => (
          <li key={r.requirement} className={TONE[r.state]}>
            <span aria-hidden="true">{MARK[r.state]} </span>
            {r.label}: <span className="font-medium">{WORD[r.state]}</span>
            {r.reasons.length ? ` · ${r.reasons.join(" · ")}` : ""}
          </li>
        ))}
      </ul>
      {request ? (
        <p className="mt-1 text-fg-muted">
          {request.mode === "schedule" ? "Schedule" : "Publish"} requested by {request.by}: {request.note ?? "it goes ahead once its waits clear."}
        </p>
      ) : checklist.blocked ? (
        <p className="mt-1 text-red-800 dark:text-red-200">It cannot be {verb} until the blocked items are fixed.</p>
      ) : checklist.queues ? (
        <p className="mt-1 text-fg-muted">Pressing the button records your request; it is {verb} by itself once the waits clear.</p>
      ) : null}
    </div>
  );
}

export function ReadinessChecklist({ query, mode = "publish_now", onLoad, reloadKey = 0 }: { query: { id: string } | { postId: string }; mode?: "publish_now" | "schedule"; onLoad?: (c: ChecklistData | null) => void; reloadKey?: number }) {
  const [data, setData] = useState<{ checklist: ChecklistData | null; request: RequestData } | null>(null);
  const key = "id" in query ? `id=${query.id}` : `postId=${query.postId}`;
  useEffect(() => {
    let live = true;
    void fetch(`/api/admin/editorial/readiness?${key}&mode=${mode}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { checklist: ChecklistData | null; request: RequestData } | null) => {
        if (!live) return;
        setData(j ?? { checklist: null, request: null });
        onLoad?.(j?.checklist ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // onLoad is a callback from the page; reloading on its identity would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, mode, reloadKey]);
  if (!data?.checklist) return null;
  return (
    <div className="rounded-lg border border-line bg-surface-muted px-3 py-2">
      <ChecklistView checklist={data.checklist} request={data.request} />
    </div>
  );
}
