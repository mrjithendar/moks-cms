"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button, Field, Input } from "@/components/ui/form";

/**
 * Recommendations → Pages that need attention (KAN-222, D-427): scan now, pause or resume new suggestions, change the
 * thresholds or put the reviewed defaults back. Each calls the admin API (admin-only, audit-logged); the page is then
 * read again. None of these changes a suggestion someone already decided on.
 */
const FIELDS = [
  { key: "windowDays", label: "Window length (days)", step: 7, hint: "Whole weeks, so each window has every weekday equally often." },
  { key: "sustainWindows", label: "Windows that must all be lower", step: 1, hint: "After the baseline window; one lower window alone is a dip, not a loss." },
  { key: "dropRatio", label: "Drop that counts (0.3 = 30%)", step: 0.05 },
  { key: "minBaselineClicks", label: "Fewest baseline clicks", step: 1 },
  { key: "minBaselineImpressions", label: "Fewest baseline impressions", step: 10 },
  { key: "maxMissingDays", label: "Days without a sync allowed", step: 1 },
  { key: "volatilityPositionSd", label: "Volatile from (position spread)", step: 0.5 },
  { key: "cannibalMinImpressions", label: "Shared query: fewest impressions", step: 10 },
  { key: "cannibalMinShare", label: "Shared query: share each page needs", step: 0.05 },
  { key: "maxSuggestions", label: "Suggestions per scan at most", step: 1 },
] as const;

export function AttentionControls({ paused, pausedBy, thresholds, custom }: { paused: boolean; pausedBy: "setting" | "environment" | null; thresholds: Record<string, unknown>; custom: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(FIELDS.map((f) => [f.key, String(thresholds[f.key] ?? "")])));
  async function send(what: string, path: string, method: "POST" | "PATCH", body: unknown) {
    setBusy(what);
    setError("");
    setNote("");
    try {
      const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; message?: string };
      if (!res.ok) setError([out.error ?? `The request failed (HTTP ${res.status}).`, ...(out.issues ?? [])].join(" "));
      else if (out.message) setNote(out.message);
      router.refresh();
    } catch {
      setError("The request did not reach the site.");
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="primary" size="sm" loading={busy === "scan"} onClick={() => send("scan", "/api/admin/seo/attention/scan", "POST", {})}>
          Scan now
        </Button>
        {pausedBy !== "environment" && (
          <Button type="button" variant="secondary" size="sm" loading={busy === "pause"} onClick={() => send("pause", "/api/admin/seo/attention", "PATCH", { paused: !paused })}>
            {paused ? "Resume new suggestions" : "Pause new suggestions"}
          </Button>
        )}
        {custom && (
          <Button type="button" variant="secondary" size="sm" loading={busy === "reset"} onClick={() => send("reset", "/api/admin/seo/attention", "PATCH", { resetThresholds: true })}>
            Reset thresholds
          </Button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {note && <Alert tone="success">{note}</Alert>}
      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-accent-text">Thresholds</summary>
        <form
          className="mt-2 grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send("save", "/api/admin/seo/attention", "PATCH", { thresholds: Object.fromEntries(FIELDS.map((f) => [f.key, Number(values[f.key])])) });
          }}
        >
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} htmlFor={`attention-${f.key}`} hint={"hint" in f ? f.hint : undefined}>
              <Input id={`attention-${f.key}`} type="number" step={f.step} min={0} value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
            </Field>
          ))}
          <div className="sm:col-span-2">
            <Button type="submit" variant="secondary" size="sm" loading={busy === "save"}>
              Save thresholds
            </Button>
          </div>
        </form>
      </details>
    </div>
  );
}
