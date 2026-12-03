"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { LocalTime } from "@/components/LocalTime";
import { Alert, Button, Textarea } from "@/components/ui/form";
import type { AltSuggestion, QueueItem } from "@/lib/media-gen/alt-text";
import { ALT_FLAG_LABEL, ALT_TEXT_MAX } from "@/lib/media-gen/alt-text-rules";
import { acceptAltSuggestionAction, rejectAltSuggestionAction } from "../alt-text-actions";

function Thumb({ item }: { item: QueueItem }) {
  if (item.visibility !== "public") {
    return (
      <span className="flex h-24 w-32 shrink-0 items-center justify-center rounded bg-surface-sunken text-xs text-fg-subtle" aria-hidden="true">
        Private
      </span>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- admin thumbnail
  return <img src={item.src} alt="" loading="lazy" width={item.width ?? undefined} height={item.height ?? undefined} className="h-24 w-32 shrink-0 rounded bg-surface-sunken object-contain" />;
}

/** One suggestion waiting for review: edit it, then Accept (saved to the image) or Reject (the image is unchanged). */
function PendingRow({ item, onDone }: { item: QueueItem; onDone: (message: string) => void }) {
  const [text, setText] = useState(item.suggestion);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [pending, start] = useTransition();
  const id = `alt-q-${item.id}`;

  function decide(kind: "accept" | "reject") {
    setError(null);
    setBusy(kind);
    start(async () => {
      try {
        const r = kind === "accept" ? await acceptAltSuggestionAction(item.id, text) : await rejectAltSuggestionAction(item.id);
        if (!r.ok) return setError(r.error);
        onDone(kind === "accept" ? `Alt text saved for ${item.filename}.` : `Suggestion for ${item.filename} rejected.`);
      } finally {
        setBusy(null);
      }
    });
  }

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 sm:flex-row">
      <Thumb item={item} />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="break-all text-sm font-medium text-fg">{item.filename}</p>
        <p className="text-xs text-fg-subtle">
          Now: {item.currentAlt ? <span className="text-fg-muted">{item.currentAlt}</span> : <span className="font-semibold text-amber-700 dark:text-amber-300">no alt text</span>}
        </p>
        <label htmlFor={id} className="block text-sm font-medium text-fg">
          Suggested alt text
        </label>
        <Textarea id={id} rows={2} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
        <p className={`text-xs ${text.trim().length > ALT_TEXT_MAX ? "text-amber-700 dark:text-amber-300" : "text-fg-subtle"}`}>
          {text.trim().length}/{ALT_TEXT_MAX} characters · {item.model} · {item.source === "bulk" ? "bulk run" : "asked for this image"}
          {item.createdBy ? ` by ${item.createdBy}` : ""} · <LocalTime iso={item.createdAt} />
        </p>
        {item.flags.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-800 dark:text-amber-200">
            {item.flags.map((f) => (
              <li key={f}>{ALT_FLAG_LABEL[f]}</li>
            ))}
          </ul>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" loading={busy === "accept"} disabled={pending || !text.trim()} onClick={() => decide("accept")}>
            Accept and save
          </Button>
          <Button type="button" variant="ghost" size="sm" loading={busy === "reject"} disabled={pending} onClick={() => decide("reject")}>
            Reject
          </Button>
        </div>
      </div>
    </li>
  );
}

/** The review queue's list: editable rows while waiting, a record once accepted or rejected. */
export function AltTextQueue({ items, status }: { items: QueueItem[]; status: AltSuggestion["status"] }) {
  const router = useRouter();
  const [done, setDone] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const shown = items.filter((i) => !done.has(i.id));

  if (status === "pending") {
    return (
      <div className="space-y-3">
        {message && <Alert tone="success">{message}</Alert>}
        {shown.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line-strong p-8 text-center text-sm text-fg-subtle">No suggestions are waiting for review.</p>
        ) : (
          <ul className="space-y-3">
            {shown.map((item) => (
              <PendingRow
                key={item.id}
                item={item}
                onDone={(text) => {
                  setDone((d) => new Set(d).add(item.id));
                  setMessage(text);
                  router.refresh();
                }}
              />
            ))}
          </ul>
        )}
      </div>
    );
  }

  if (items.length === 0) return <p className="rounded-xl border border-dashed border-line-strong p-8 text-center text-sm text-fg-subtle">Nothing here yet.</p>;
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item.id} className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 sm:flex-row">
          <Thumb item={item} />
          <div className="min-w-0 flex-1 space-y-1 text-sm">
            <p className="break-all font-medium text-fg">{item.filename}</p>
            <p className="text-fg-muted">
              <span className="text-fg-subtle">Suggested: </span>
              {item.suggestion}
            </p>
            {item.status === "accepted" && item.finalAlt !== null && item.finalAlt !== item.suggestion && (
              <p className="text-fg-muted">
                <span className="text-fg-subtle">Saved as: </span>
                {item.finalAlt}
              </p>
            )}
            <p className="text-xs text-fg-subtle">
              {item.status === "accepted" ? "Accepted" : "Rejected"}
              {item.decidedBy ? ` by ${item.decidedBy}` : ""}
              {item.decidedAt ? (
                <>
                  {" "}
                  · <LocalTime iso={item.decidedAt} />
                </>
              ) : null}{" "}
              · {item.model}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}
