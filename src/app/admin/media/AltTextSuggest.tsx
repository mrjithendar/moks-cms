"use client";

import { useEffect, useState, useTransition } from "react";
import { Alert, Button, Textarea } from "@/components/ui/form";
import type { AltSuggestion } from "@/lib/media-gen/alt-text";
import { ALT_FLAG_LABEL, ALT_TEXT_MAX } from "@/lib/media-gen/alt-text-rules";
import { acceptAltSuggestionAction, pendingAltSuggestionAction, rejectAltSuggestionAction, suggestAltTextAction } from "./alt-text-actions";

/**
 * Attachment details → Suggest alt text (D-132). A vision model looks at the image and suggests alt text; it is shown
 * here for review (and can be edited) and is saved to the image only with Accept. A suggestion the library's bulk run
 * wrote for this image is shown the same way.
 */
export function AltTextSuggest({ mediaId, onAccepted }: { mediaId: string; onAccepted: (alt: string) => void }) {
  const [suggestion, setSuggestion] = useState<AltSuggestion | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"suggest" | "accept" | "reject" | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    pendingAltSuggestionAction(mediaId)
      .then((p) => {
        if (live && p) {
          setSuggestion(p);
          setText(p.suggestion);
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [mediaId]);

  function act(kind: "suggest" | "accept" | "reject", work: () => Promise<void>) {
    setError(null);
    setBusy(kind);
    start(async () => {
      try {
        await work();
      } finally {
        setBusy(null);
      }
    });
  }

  const suggest = () =>
    act("suggest", async () => {
      const r = await suggestAltTextAction(mediaId);
      if (!r.ok) return setError(r.error);
      setSuggestion(r.value);
      setText(r.value.suggestion);
    });

  const accept = () =>
    act("accept", async () => {
      if (!suggestion) return;
      const r = await acceptAltSuggestionAction(suggestion.id, text);
      if (!r.ok) return setError(r.error);
      setSuggestion(null);
      onAccepted(r.value.alt);
    });

  const reject = () =>
    act("reject", async () => {
      if (!suggestion) return;
      const r = await rejectAltSuggestionAction(suggestion.id);
      if (!r.ok) return setError(r.error);
      setSuggestion(null);
    });

  const boxId = `alt-suggestion-${mediaId}`;
  return (
    <div className="space-y-2">
      {!suggestion && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" loading={busy === "suggest"} disabled={pending} onClick={suggest}>
            ✨ Suggest alt text
          </Button>
          <span className="text-xs text-fg-subtle">A vision model looks at the image. Nothing is saved until you accept.</span>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {suggestion && (
        <div role="group" aria-labelledby={`${boxId}-title`} className="space-y-2 rounded-lg border border-line-strong bg-surface-muted p-3">
          <p id={`${boxId}-title`} className="text-sm font-medium text-fg">
            Suggested alt text <span className="font-normal text-fg-subtle">· {suggestion.source === "bulk" ? "from the bulk run" : "by"} {suggestion.model}</span>
          </p>
          <label htmlFor={boxId} className="sr-only">
            Suggested alt text (edit before accepting)
          </label>
          <Textarea id={boxId} rows={2} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
          <p className={`text-xs ${text.trim().length > ALT_TEXT_MAX ? "text-amber-700 dark:text-amber-300" : "text-fg-subtle"}`}>
            {text.trim().length}/{ALT_TEXT_MAX} characters. Check that it describes what is visible and names no one; edit it if needed.
          </p>
          {suggestion.flags.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-800 dark:text-amber-200">
              {suggestion.flags.map((f) => (
                <li key={f}>{ALT_FLAG_LABEL[f]}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" loading={busy === "accept"} disabled={pending || !text.trim()} onClick={accept}>
              Accept and save
            </Button>
            <Button type="button" variant="ghost" size="sm" loading={busy === "reject"} disabled={pending} onClick={reject}>
              Reject
            </Button>
            <Button type="button" variant="ghost" size="sm" loading={busy === "suggest"} disabled={pending} onClick={suggest}>
              Suggest again
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
