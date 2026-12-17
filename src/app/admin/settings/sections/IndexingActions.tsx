"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button, Field, Textarea } from "@/components/ui/form";

/**
 * Settings → AI & SEO → IndexNow → Indexing protection: client buttons and the request form (KAN-221, D-426). Each calls
 * the admin API (/api/admin/seo/indexing), which is admin-only and audit-logged; the page is then read again.
 */
function useSend() {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  async function send(what: string, path: string, method: "POST" | "PATCH" | "PUT", body: unknown): Promise<Record<string, unknown> | null> {
    setBusy(what);
    setError("");
    setNote("");
    try {
      const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] } & Record<string, unknown>;
      if (!res.ok) {
        setError([out.error ?? `The request failed (HTTP ${res.status}).`, ...(out.issues ?? []).slice(0, 3)].join(" "));
        return null;
      }
      router.refresh();
      return out;
    } catch {
      setError("The request did not reach the site.");
      return null;
    } finally {
      setBusy("");
    }
  }
  return { busy, error, note, setNote, send };
}

export function IndexingSwitches({ paused, routeAutoSubmissions }: { paused: boolean; routeAutoSubmissions: boolean }) {
  const { busy, error, send } = useSend();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={paused ? "primary" : "secondary"} loading={busy === "pause"} onClick={() => send("pause", "/api/admin/seo/indexing", "PUT", { paused: !paused })}>
          {paused ? "Resume submissions" : "Pause submissions"}
        </Button>
        <Button type="button" variant="secondary" loading={busy === "route"} onClick={() => send("route", "/api/admin/seo/indexing", "PUT", { routeAutoSubmissions: !routeAutoSubmissions })}>
          {routeAutoSubmissions ? "Send automatic submissions without approval" : "Require approval for automatic submissions"}
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

export function IndexingDecision({ ids, label }: { ids: string[]; label?: string }) {
  const { busy, error, send } = useSend();
  if (!ids.length) return null;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" loading={busy === "approve"} onClick={() => send("approve", "/api/admin/seo/indexing/submissions", "PATCH", { ids, action: "approve" })}>
          {label ?? "Approve"}
        </Button>
        <Button type="button" variant="ghost" loading={busy === "cancel"} onClick={() => send("cancel", "/api/admin/seo/indexing/submissions", "PATCH", { ids, action: "cancel" })}>
          Cancel
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

export function IndexingRequestForm() {
  const { busy, error, note, setNote, send } = useSend();
  const [urls, setUrls] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const list = urls.split(/\s+/).map((u) => u.trim()).filter(Boolean);
        const out = (await send("request", "/api/admin/seo/indexing/submissions", "POST", { urls: list })) as { result?: { queued: unknown[]; deduplicated: unknown[]; excluded: { reason: string }[]; providersSkipped: { why: string }[] } } | null;
        if (out?.result) {
          const r = out.result;
          setNote(`${r.queued.length} waiting for approval, ${r.deduplicated.length} already requested, ${r.excluded.length} not eligible${r.excluded.length ? ` (${[...new Set(r.excluded.map((x) => x.reason))].join(", ")})` : ""}.${r.providersSkipped.map((p) => ` ${p.why}`).join("")}`);
          setUrls("");
        }
      }}
    >
      <Field label="URLs to submit" htmlFor="ix-urls" hint="One per line: this site's addresses or paths. Each is checked; only public, published, canonical pages can be submitted, and nothing is sent before an admin approves it.">
        <Textarea id="ix-urls" rows={4} value={urls} onChange={(e) => setUrls(e.target.value)} className="font-mono text-xs" />
      </Field>
      <Button type="submit" variant="secondary" loading={busy === "request"} disabled={!urls.trim()}>
        Request submission
      </Button>
      {error && <Alert>{error}</Alert>}
      {note && <Alert tone="info">{note}</Alert>}
    </form>
  );
}
