"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Alert, Button } from "@/components/ui/form";
import type { AltRun } from "@/lib/media-gen/alt-text";
import { altRunStatusAction, cancelAltRunAction, startAltRunAction } from "./alt-text-actions";

type Status = { run: AltRun | null; pending: number; missing: number };

const active = (run: AltRun | null) => run?.status === "queued" || run?.status === "running";
const POLL_MS = 3_000;
const OUTCOME: Record<AltRun["status"], string> = { queued: "Waiting to start", running: "Running", done: "Finished", failed: "Stopped", cancelled: "Cancelled" };

/**
 * The media library's bulk action (D-132): suggest alt text for every public image missing it. Admins start it; it
 * runs in the background in batches, and this shows its progress. Suggestions go to the review queue, never straight
 * to the images.
 */
export function AltTextBulk({ initial, isAdmin, showReviewLink = true, compact = false }: { initial: Status; isAdmin: boolean; showReviewLink?: boolean; compact?: boolean }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>(initial);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const wasActive = useRef(active(initial.run));
  const running = active(status.run);

  useEffect(() => {
    if (!running) return;
    let live = true;
    const timer = window.setInterval(() => {
      altRunStatusAction()
        .then((s) => live && setStatus(s))
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [running]);

  // When a run ends, the library's counts and badges are out of date.
  useEffect(() => {
    if (wasActive.current && !running) router.refresh();
    wasActive.current = running;
  }, [running, router]);

  function startRun() {
    const n = status.missing;
    if (!window.confirm(`Send ${n} image(s) to the vision model? Each one is a model call counted against this site's LiteLLM budget. The suggestions go to the review queue; no image changes until someone accepts.`)) return;
    setMessage(null);
    start(async () => {
      const r = await startAltRunAction();
      if (!r.ok) return setMessage({ tone: "error", text: r.error });
      setStatus((s) => ({ ...s, run: r.value }));
    });
  }

  function stopRun() {
    setMessage(null);
    start(async () => {
      const r = await cancelAltRunAction();
      if (!r.ok) return setMessage({ tone: "error", text: r.error });
      setStatus(await altRunStatusAction());
      if (r.message) setMessage({ tone: "success", text: r.message });
    });
  }

  const run = status.run;
  if (!run && status.missing === 0 && status.pending === 0) return null;
  const pct = run && run.total > 0 ? Math.min(100, Math.round((run.processed / run.total) * 100)) : 0;

  // The media library's notices are one line each (UI plan phase 5, D-336): the same run, start, stop and review, said
  // in a line, with the progress bar under it while a run goes.
  if (compact) {
    return (
      <div className="px-4 py-2.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="mr-auto min-w-0 text-fg-muted" aria-live="polite">
            <span className="font-medium text-fg">AI alt text:</span>{" "}
            {running && run
              ? `${OUTCOME[run.status]}, ${run.processed} of ${run.total} image(s) looked at${run.failed ? `, ${run.failed} failed` : ""}.`
              : status.missing > 0
                ? `${status.missing} public image(s) without alt text or a suggestion.`
                : "every public image has alt text or a suggestion waiting."}
          </span>
          {isAdmin && !running && status.missing > 0 && (
            <Button type="button" size="sm" variant="secondary" loading={pending} onClick={startRun}>
              ✨ Suggest for {status.missing}
            </Button>
          )}
          {isAdmin && running && (
            <Button type="button" size="sm" variant="ghost" loading={pending} onClick={stopRun}>
              Stop
            </Button>
          )}
          {showReviewLink && status.pending > 0 && (
            <Link href="/admin/media/alt-text" className="inline-flex min-h-9 items-center font-semibold underline">
              Review {status.pending} suggestion(s)
            </Link>
          )}
        </p>
        {running && run && (
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-label="Alt text suggestions" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.processed}>
            <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
          </div>
        )}
        {message && <div className="mt-2"><Alert tone={message.tone}>{message.text}</Alert></div>}
      </div>
    );
  }

  return (
    <section aria-labelledby="alt-bulk-title" className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="alt-bulk-title" className="mr-auto font-semibold text-fg">
          AI alt text
        </h2>
        {isAdmin && !running && status.missing > 0 && (
          <Button type="button" size="sm" variant="secondary" loading={pending} onClick={startRun}>
            ✨ Suggest alt text for {status.missing} image(s)
          </Button>
        )}
        {isAdmin && running && (
          <Button type="button" size="sm" variant="ghost" loading={pending} onClick={stopRun}>
            Stop
          </Button>
        )}
        {showReviewLink && status.pending > 0 && (
          <Link href="/admin/media/alt-text" className="text-sm font-semibold underline">
            Review {status.pending} suggestion(s) →
          </Link>
        )}
      </div>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      {running && run ? (
        <div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-label="Alt text suggestions" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.processed}>
            <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1 text-sm text-fg-muted" aria-live="polite">
            {OUTCOME[run.status]}: {run.processed} of {run.total} image(s) looked at, {run.suggested} suggestion(s) written{run.failed ? `, ${run.failed} failed` : ""}. You can leave this page.
          </p>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">
          {status.missing > 0
            ? `${status.missing} public image(s) have no alt text and no suggestion waiting. ${isAdmin ? "A vision model can suggest it for all of them: the suggestions wait for review and nothing is saved until someone accepts." : "An admin can have a vision model suggest it for all of them."} Private images: use Suggest alt text in each one's details.`
            : "Every public image has alt text or a suggestion waiting for review."}
          {run && (
            <>
              {" "}
              Last run: {OUTCOME[run.status].toLowerCase()}, {run.suggested} suggestion(s) written{run.failed ? `, ${run.failed} failed` : ""}
              {run.costUsd > 0 ? `, $${run.costUsd.toFixed(4)} charged by LiteLLM` : ""}.{run.error ? ` ${run.error}` : ""}
            </>
          )}
        </p>
      )}
    </section>
  );
}
