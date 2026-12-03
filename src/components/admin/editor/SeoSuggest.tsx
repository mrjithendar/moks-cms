"use client";

import { useEffect, useId, useState } from "react";
import { seoSuggestStatusAction, suggestSeoMetaAction } from "@/app/admin/_actions/seo-suggest";
import { Alert, Button } from "@/components/ui/form";
import type { MetaAvailability, MetaKind, MetaSuggestions } from "@/lib/seo/meta-suggest";
import { FIELD_NAME, type MetaField } from "@/lib/seo/meta-suggest-rules";

/** The buttons' on/off state, asked once a minute for the whole editor (both buttons share it). */
const STATUS_TTL_MS = 60_000;
let statusCache: { at: number; value: Promise<MetaAvailability> } | null = null;

function loadStatus(): Promise<MetaAvailability> {
  if (!statusCache || Date.now() - statusCache.at > STATUS_TTL_MS) {
    // Unknown (offline, an older server) counts as on: the Suggest call itself says what is wrong.
    statusCache = { at: Date.now(), value: seoSuggestStatusAction().catch((): MetaAvailability => ({ ok: true })) };
  }
  return statusCache.value;
}

/** Tests: forget the shared status. */
export function resetSeoSuggestStatus() {
  statusCache = null;
}

const BUTTON: Record<MetaField, string> = { seoTitle: "Suggest title", seoDescription: "Suggest description" };

/**
 * ✨ Suggest under the SEO title or meta description field of the post and page editors (D-131). A model suggests up
 * to three options from the text in the editor (unsaved edits included); Use puts one in the field, where the author
 * can edit it. Nothing is saved here: the post or page changes only when the author saves it. Off, with the reason,
 * when no model is configured or the LiteLLM budget is used up.
 */
export function SeoSuggest({
  field,
  kind,
  id,
  title,
  summary,
  body,
  current,
  onPick,
}: {
  field: MetaField;
  kind: MetaKind;
  /** The saved post's id or page's slug; null before the first save. */
  id: string | null;
  title: string;
  summary: string;
  body: string;
  current: string | null;
  onPick: (text: string) => void;
}) {
  const base = useId();
  const [status, setStatus] = useState<MetaAvailability | null>(null);
  const [offReason, setOffReason] = useState<string | null>(null);
  const [result, setResult] = useState<MetaSuggestions | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = FIELD_NAME[field];
  const off = offReason ?? (status && !status.ok ? status.reason : null);

  useEffect(() => {
    let live = true;
    void loadStatus().then((s) => {
      if (live) setStatus(s);
    });
    return () => {
      live = false;
    };
  }, []);

  async function suggest() {
    setBusy(true);
    setError(null);
    try {
      const r = await suggestSeoMetaAction({ kind, id, field, title, summary, body, current });
      if (r.ok) {
        setResult(r.value);
        setPicked(null);
      } else if (r.off) {
        setOffReason(r.error);
        setResult(null);
      } else setError(r.error);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" loading={busy} disabled={Boolean(off)} onClick={suggest} aria-describedby={off ? `${base}-off` : undefined}>
          ✨ {BUTTON[field]}
        </Button>
        {off && (
          <span id={`${base}-off`} className="text-xs text-fg-subtle">
            {off}
          </span>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {result && !off && (
        <div role="group" aria-labelledby={`${base}-title`} className="space-y-2 rounded-lg border border-line-strong bg-surface-muted p-3">
          <p id={`${base}-title`} className="text-sm font-medium text-fg">
            Suggested {name}s <span className="font-normal text-fg-subtle">· {result.alias}{result.queries ? `, with ${result.queries} search ${result.queries === 1 ? "query" : "queries"}` : ""}</span>
          </p>
          <ul className="space-y-2">
            {result.options.map((o) => (
              <li key={o} className="flex items-start gap-2">
                <Button type="button" size="sm" variant={picked === o ? "primary" : "secondary"} aria-pressed={picked === o} aria-label={`Use this ${name}: ${o}`}
                  onClick={() => {
                    onPick(o);
                    setPicked(o);
                  }}>
                  Use
                </Button>
                <span className="min-w-0 pt-1.5 text-sm text-fg">
                  {o} <span className="whitespace-nowrap text-xs text-fg-subtle">({o.length} characters)</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-fg-subtle">
            Use puts the text in the field, where you can edit it. Check it against the {kind === "post" ? "article" : "page"}: nothing is saved until you save the {kind}.
            {result.dropped ? ` ${result.dropped} more ${result.dropped === 1 ? "was" : "were"} left out (outside the length limits, a repeat, or a number the ${kind === "post" ? "article" : "page"} does not state).` : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" loading={busy} onClick={suggest}>
              Suggest again
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setResult(null)}>
              Close
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
