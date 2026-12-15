"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { InlinePanel } from "@/components/admin/InlinePanel";
import { Button } from "@/components/ui/form";

type Result = { ok: boolean; text: string };

async function post(runId: string, body: unknown): Promise<{ ok: boolean; data: { runId?: string; existing?: boolean; error?: string; issues?: string[]; reference?: string } }> {
  try {
    const res = await fetch(`/api/admin/crewai/runs/${runId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, data: (await res.json().catch(() => ({}))) as never };
  } catch {
    return { ok: false, data: { error: "Network error." } };
  }
}

const message = (d: { error?: string; issues?: string[]; reference?: string }) => [d.error ?? "Something went wrong.", ...(d.issues ?? [])].join(" ") + (d.reference ? ` (ref ${d.reference})` : "");

/**
 * Cancel (while the run is going), Re-run (once it has finished: same inputs, or edited ones) and Copy run ID. `blocked`
 * says why this flow is not re-run from the console (drafting, publish, per-story news runs). A re-run opens the new run.
 * "Re-run with changed inputs" opens its form in place under the buttons (a menu and a dialog until D-332).
 */
export function RunActions({ runId, live, inputs, blocked, retrying = false }: { runId: string; live: boolean; inputs: Record<string, unknown>; blocked: string | null; retrying?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => JSON.stringify(inputs, null, 2));
  const [draftError, setDraftError] = useState<string | null>(null);
  const panelId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const closeEditing = () => {
    setEditing(false);
    opener.current?.focus();
  };

  const rerun = async (edited?: Record<string, unknown>) => {
    setBusy("rerun");
    setResult(null);
    const r = await post(runId, { action: "rerun", ...(edited ? { inputs: edited } : {}) });
    setBusy(null);
    if (!r.ok) {
      if (edited) setDraftError(message(r.data));
      else setResult({ ok: false, text: message(r.data) });
      return;
    }
    setEditing(false);
    if (r.data.existing) setResult({ ok: true, text: "A run of this flow for the same target is already going: opening it." });
    if (r.data.runId) router.push(`/admin/crewai/runs/${r.data.runId}`);
  };

  // D-176: a run waiting to retry skips the rest of its wait.
  const retryNow = async () => {
    setBusy("retry");
    setResult(null);
    const r = await post(runId, { action: "retry" });
    setBusy(null);
    setResult(r.ok ? { ok: true, text: "The next attempt starts now." } : { ok: false, text: message(r.data) });
    router.refresh();
  };

  const cancel = async () => {
    if (!window.confirm("Cancel this run? Work already saved stays; the current step stops.")) return;
    setBusy("cancel");
    setResult(null);
    const r = await post(runId, { action: "cancel" });
    setBusy(null);
    setResult(r.ok ? { ok: true, text: "Cancelled." } : { ok: false, text: message(r.data) });
    router.refresh();
  };

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <div className="flex flex-wrap gap-2">
        {retrying && (
          <Button type="button" variant="secondary" size="sm" loading={busy === "retry"} onClick={() => void retryNow()}>
            Retry now
          </Button>
        )}
        {live && (
          <Button type="button" variant="danger" size="sm" loading={busy === "cancel"} onClick={() => void cancel()}>
            Cancel run
          </Button>
        )}
        {!live && (
          <>
            <Button type="button" variant="secondary" size="sm" loading={busy === "rerun" && !editing} disabled={Boolean(blocked)} title={blocked ?? "Re-run with the same inputs"} onClick={() => void rerun()}>
              Re-run
            </Button>
            <Button
              ref={opener}
              type="button"
              variant="ghost"
              size="sm"
              disabled={Boolean(blocked)}
              aria-expanded={editing}
              aria-controls={editing ? panelId : undefined}
              onClick={() => {
                setDraftError(null);
                setEditing((e) => !e);
              }}
            >
              Re-run with changed inputs
            </Button>
          </>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={() => { void navigator.clipboard?.writeText(runId); setResult({ ok: true, text: "Run ID copied." }); }}>
          Copy run ID
        </Button>
      </div>
      {blocked && !live && <p className="max-w-sm text-xs text-fg-subtle sm:text-right">{blocked}</p>}
      {result && <p role="status" className={`text-xs ${result.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}`}>{result.text}</p>}
      <InlinePanel
        id={panelId}
        open={editing}
        onClose={closeEditing}
        title="Re-run with changed inputs"
        className="sm:w-[32rem] sm:max-w-full"
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={closeEditing}>Cancel</Button>
            <Button
              type="button"
              loading={busy === "rerun"}
              onClick={() => {
                let parsed: unknown;
                try {
                  parsed = JSON.parse(draft || "{}");
                } catch {
                  setDraftError("The inputs are not valid JSON.");
                  return;
                }
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                  setDraftError("The inputs must be a JSON object.");
                  return;
                }
                void rerun(parsed as Record<string, unknown>);
              }}
            >
              Start run
            </Button>
          </div>
        }
      >
        <p className="mb-3 text-sm text-fg-muted">The flow checks the inputs against its own input model before it starts; a field it does not know is refused. The new run is a manual run in your name.</p>
        <label htmlFor="rerun-inputs" className="mb-1 block text-sm font-medium text-fg">Inputs (JSON)</label>
        <textarea id="rerun-inputs" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} rows={12} aria-invalid={draftError ? true : undefined} aria-describedby={draftError ? "rerun-error" : undefined} className="block w-full rounded-lg border border-line-strong bg-surface p-3 font-mono text-sm text-fg" />
        {draftError && <p id="rerun-error" role="alert" className="mt-2 text-sm text-danger">{draftError}</p>}
      </InlinePanel>
    </div>
  );
}
