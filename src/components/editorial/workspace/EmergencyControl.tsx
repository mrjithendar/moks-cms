"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button, Input } from "@/components/ui/form";
import {
  EDITORIAL_MODES,
  MODE_HELP,
  MODE_LABELS,
  type EditorialMode,
} from "@/lib/editorial/policy";

export type QueueRun = {
  runId: string;
  number: number | null;
  flowLabel: string;
  status: string;
  currentStep: string | null;
  triggeredBy: string;
  startedAt: string;
};

/**
 * KAN-162 (D-395): the Calendar's Emergency control panel. One mode for the whole automation (Normal, Drain, Stop,
 * Human approval only), chosen with a confirmation and an optional reason, saved compare-and-set on the version this
 * page was drawn with (POST /api/admin/editorial/mode; a 409 means another admin changed it first and the page shows
 * theirs). Below it the queued and running flow runs, each with Cancel (POST /api/admin/crewai/runs/{id}).
 */
export function EmergencyControl({
  mode,
  version,
  changedBy,
  changedAt,
  reason,
  queue,
  more,
  runsHref,
  timeZone,
}: {
  mode: EditorialMode;
  version: number;
  changedBy: string | null;
  changedAt: string | null;
  reason: string;
  queue: QueueRun[];
  more: boolean;
  runsHref: string;
  timeZone: string;
}) {
  const router = useRouter();
  const [choice, setChoice] = useState<EditorialMode>(mode);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function post(
    url: string,
    body: unknown,
  ): Promise<{ ok: boolean; data: { error?: string } }> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return {
      ok: res.ok,
      data: (await res.json().catch(() => ({}))) as { error?: string },
    };
  }

  async function apply() {
    if (choice === mode) return;
    if (
      !window.confirm(
        `Set the emergency control to ${MODE_LABELS[choice]}? ${MODE_HELP[choice]}`,
      )
    )
      return;
    setBusy("mode");
    setError(null);
    setNotice(null);
    try {
      const r = await post("/api/admin/editorial/mode", {
        mode: choice,
        version,
        reason: why,
      });
      if (!r.ok) {
        setError(r.data.error ?? "The change was not saved.");
        router.refresh();
        return;
      }
      setWhy("");
      setNotice(`Emergency control set to ${MODE_LABELS[choice]}.`);
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(null);
    }
  }

  async function cancel(run: QueueRun) {
    if (
      !window.confirm(
        `Cancel ${run.flowLabel} run #${run.number ?? "?"}? A running run stops at its next step.`,
      )
    )
      return;
    setBusy(run.runId);
    setError(null);
    setNotice(null);
    try {
      const r = await post(`/api/admin/crewai/runs/${run.runId}`, {
        action: "cancel",
      });
      if (!r.ok) setError(r.data.error ?? "The run was not cancelled.");
      else
        setNotice(
          `${run.flowLabel} run #${run.number ?? "?"} is being cancelled.`,
        );
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(null);
    }
  }

  const when = (iso: string) =>
    new Date(iso).toLocaleString("en-GB", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    });

  return (
    <div className="space-y-4" data-emergency-control="">
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-fg">
          Mode now: <span data-mode={mode}>{MODE_LABELS[mode]}</span>
        </legend>
        {mode !== "normal" && (
          <p className="text-xs text-fg-muted">
            Set by {changedBy ?? "an admin"}
            {changedAt ? ` on ${when(changedAt)}` : ""}
            {reason ? `: ${reason}` : ""}.
          </p>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          {EDITORIAL_MODES.map((m) => (
            <label
              key={m}
              className={`flex min-w-0 cursor-pointer gap-2 rounded-lg border p-3 text-sm ${choice === m ? "border-accent bg-accent/5" : "border-line"}`}
            >
              <input
                type="radio"
                name="editorial-mode"
                value={m}
                checked={choice === m}
                onChange={() => setChoice(m)}
                className="mt-1"
              />
              <span className="min-w-0">
                <span className="block font-medium text-fg">
                  {MODE_LABELS[m]}
                </span>
                <span className="block text-xs text-fg-muted [overflow-wrap:anywhere]">
                  {MODE_HELP[m]}
                </span>
              </span>
            </label>
          ))}
        </div>
        {choice !== "normal" && choice !== mode && (
          <label className="block text-sm">
            <span className="text-fg-muted">
              Reason (optional, shown on the Calendar)
            </span>
            <Input
              value={why}
              maxLength={300}
              onChange={(e) => setWhy(e.target.value)}
            />
          </label>
        )}
        <Button
          type="button"
          variant={choice === "normal" ? "primary" : "danger"}
          size="sm"
          disabled={choice === mode || busy !== null}
          onClick={apply}
        >
          {busy === "mode" ? "Saving…" : `Set to ${MODE_LABELS[choice]}`}
        </Button>
      </fieldset>

      {error && <Alert tone="error">{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}

      <section aria-labelledby="queue-h">
        <h3 id="queue-h" className="mb-2 text-sm font-semibold text-fg">
          Queued and running work ({queue.length}
          {more ? "+" : ""})
        </h3>
        {queue.length === 0 ? (
          <p className="text-sm text-fg-muted">Nothing is queued or running.</p>
        ) : (
          <ul
            className="divide-y divide-line rounded-lg border border-line"
            data-queue=""
          >
            {queue.map((r) => (
              <li
                key={r.runId}
                className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
              >
                <span className="min-w-0">
                  <Link
                    href={`/admin/crewai/runs/${r.runId}`}
                    className="font-medium text-fg underline [overflow-wrap:anywhere]"
                  >
                    {r.flowLabel} #{r.number ?? "?"}
                  </Link>
                  <span className="block text-xs text-fg-muted [overflow-wrap:anywhere]">
                    {r.status}
                    {r.currentStep ? ` at ${r.currentStep}` : ""} ·{" "}
                    {r.triggeredBy} · started {when(r.startedAt)}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => cancel(r)}
                  aria-label={`Cancel ${r.flowLabel} run ${r.number ?? ""}`}
                >
                  {busy === r.runId ? "…" : "Cancel"}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {more && (
          <p className="mt-2 text-xs">
            <Link href={runsHref} className="underline">
              See all queued and running runs
            </Link>
          </p>
        )}
      </section>
    </div>
  );
}
