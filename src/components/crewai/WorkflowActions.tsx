"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";
import { ConfirmDialog } from "./ConfirmDialog";

type ApiError = { error?: string; issues?: string[]; reference?: string };
const message = (d: ApiError) => [d.error ?? "Something went wrong.", ...(d.issues ?? [])].join(" ") + (d.reference ? ` (ref ${d.reference})` : "");

const LIVE = ["queued", "running", "retrying"];
const RETRYABLE = ["retrying", "failed", "timed_out", "cancelled"];

/**
 * Retry and Cancel for a workflow's latest run (AI & automation → Flows → Editorial workflows; D-183), each behind a confirmation. Retry:
 * a run waiting to retry starts its next attempt now; a failed, timed-out or cancelled one starts once more as a new run
 * with the same inputs (the agent links it to the run it retries, D-176). Both go through /api/admin/crewai/runs/{id},
 * which checks the role, the origin and the flow's start rules, and writes the audit log.
 */
export function WorkflowActions({ runId, status, label, blocked }: { runId: string | null; status: string | null; label: string; blocked: string | null }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<"retry" | "cancel" | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  if (!runId || !status) return null;
  const live = LIVE.includes(status);
  const retryable = RETRYABLE.includes(status);

  const act = async (action: "retry" | "cancel") => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/api/admin/crewai/runs/${runId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const data = (await res.json().catch(() => ({}))) as ApiError & { runId?: string };
      setConfirm(null);
      if (!res.ok) {
        setResult({ ok: false, text: message(data) });
        return;
      }
      if (action === "retry" && data.runId && data.runId !== runId) {
        router.push(`/admin/crewai/runs/${data.runId}`);
        return;
      }
      setResult({ ok: true, text: action === "retry" ? "Retrying now." : "Cancelled." });
      router.refresh();
    } catch {
      setResult({ ok: false, text: "Network error." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {retryable && (
        <Button type="button" size="sm" variant="secondary" disabled={Boolean(blocked) && status !== "retrying"} title={status !== "retrying" ? (blocked ?? undefined) : undefined} onClick={() => setConfirm("retry")}>
          {status === "retrying" ? "Retry now" : "Retry"}
        </Button>
      )}
      {live && (
        <Button type="button" size="sm" variant="danger" onClick={() => setConfirm("cancel")}>
          Cancel run
        </Button>
      )}
      {result && (
        <p role={result.ok ? "status" : "alert"} className={`basis-full text-sm ${result.ok ? "text-fg-muted" : "text-danger"}`}>
          {result.text}
        </p>
      )}
      <ConfirmDialog
        open={confirm === "retry"}
        title={status === "retrying" ? `Start ${label}'s next attempt now?` : `Retry ${label}?`}
        confirmLabel={status === "retrying" ? "Retry now" : "Retry"}
        tone="primary"
        busy={busy}
        onConfirm={() => void act("retry")}
        onCancel={() => setConfirm(null)}
      >
        <p>
          {status === "retrying"
            ? "The run skips the rest of its wait and starts its next attempt."
            : "A new run starts with the same inputs, linked to this one. It may call models again and cost money."}
        </p>
      </ConfirmDialog>
      <ConfirmDialog open={confirm === "cancel"} title={`Cancel ${label}'s run?`} confirmLabel="Cancel run" busy={busy} onConfirm={() => void act("cancel")} onCancel={() => setConfirm(null)}>
        <p>The current step stops. Work already saved stays.</p>
      </ConfirmDialog>
    </>
  );
}
