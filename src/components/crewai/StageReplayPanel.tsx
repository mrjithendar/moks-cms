"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";

export type StageView = { stage: string; order: number; attempt: number; status: string; effect: string | null; reason: string | null };
export type ReplayEntry = { at: string | null; actor: string; action: string; stage: string | null };

async function post(runId: string, path: "replay" | "reconcile", body: unknown): Promise<{ ok: boolean; data: { run?: { id?: string } | null; agentError?: string | null; error?: string } }> {
  try {
    const res = await fetch(`/api/admin/editorial/runs/${runId}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, data: (await res.json().catch(() => ({}))) as never };
  } catch {
    return { ok: false, data: { error: "Network error." } };
  }
}

const LABEL: Record<string, string> = { committed: "done", reconciled: "done (reconciled)", started: "started", uncertain: "waits for you", invalidated: "invalidated" };

/**
 * KAN-206 (D-411): the run's checkpointed stages with Replay (an ended run: that stage and every later one run again in
 * a new run of the same lineage; an earlier approval of the old draft can no longer publish) and, for a side effect the
 * agent could not confirm, "It happened" / "It didn't happen". Each press goes through the audited admin routes.
 */
export function StageReplayPanel({ runId, live, stages, history }: { runId: string; live: boolean; stages: StageView[]; history: ReplayEntry[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const waiting = stages.some((s) => s.status === "uncertain");

  const replay = async (stage: string) => {
    const reason = window.prompt(`Replay "${stage}" and every later stage? They run again in a new run, and an earlier approval of this draft can no longer publish it.\n\nReason (optional):`);
    if (reason === null) return;
    setBusy(`replay:${stage}`);
    setResult(null);
    const r = await post(runId, "replay", { stage, reason });
    setBusy(null);
    const next = r.data.run?.id;
    if (r.ok && next) return router.push(`/admin/crewai/runs/${next}`);
    // The replay is recorded (stages invalidated, audited) even when the agent could not start the new run yet.
    setResult(r.ok ? { ok: true, text: "Replay recorded." } : { ok: false, text: r.data.error ?? (r.data.agentError ? `Replay recorded, but the agent did not start the new run: ${r.data.agentError}` : "The replay was refused.") });
    router.refresh();
  };

  const settle = async (stage: string, outcome: "happened" | "not_happened") => {
    if (!window.confirm(outcome === "happened" ? `Record that "${stage}" happened? A rerun reuses it.` : `Record that "${stage}" did not happen? It runs again under the same key.`)) return;
    setBusy(`settle:${stage}`);
    setResult(null);
    const r = await post(runId, "reconcile", { stage, outcome });
    setBusy(null);
    setResult(r.ok ? { ok: true, text: "Recorded." } : { ok: false, text: r.data.error ?? "It could not be recorded." });
    router.refresh();
  };

  return (
    <section aria-labelledby="stages-h" className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <h2 id="stages-h" className="text-sm font-semibold text-fg">Stage checkpoints</h2>
      <ul className="divide-y divide-line text-sm">
        {stages.map((s) => (
          <li key={`${s.stage}:${s.attempt}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="text-fg [overflow-wrap:anywhere]">
              <code>{s.stage}</code> · attempt {s.attempt} · {LABEL[s.status] ?? s.status}
              {s.effect ? ` · ${s.effect}` : ""}
              {s.reason ? ` (${s.reason.replace(/_/g, " ")})` : ""}
            </span>
            <span className="flex gap-2">
              {s.status === "uncertain" && (
                <>
                  <Button type="button" variant="secondary" size="sm" loading={busy === `settle:${s.stage}`} disabled={busy !== null} onClick={() => void settle(s.stage, "happened")}>It happened</Button>
                  <Button type="button" variant="ghost" size="sm" loading={busy === `settle:${s.stage}`} disabled={busy !== null} onClick={() => void settle(s.stage, "not_happened")}>It didn&apos;t happen</Button>
                </>
              )}
              {!live && !waiting && (s.status === "committed" || s.status === "reconciled") && (
                <Button type="button" variant="ghost" size="sm" loading={busy === `replay:${s.stage}`} disabled={busy !== null} onClick={() => void replay(s.stage)}>Replay</Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {result && <p role="status" className={result.ok ? "text-sm text-fg-muted" : "text-sm text-danger"}>{result.text}</p>}
      {history.length > 0 && (
        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer hover:text-fg">Replay and reconciliation history</summary>
          <ul className="mt-1 space-y-0.5">
            {history.map((h, i) => (
              <li key={i}>{h.at ?? ""} · {h.actor} · {h.action === "editorial.run.replay" ? "replayed" : "reconciled"}{h.stage ? ` ${h.stage}` : ""}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
