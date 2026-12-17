"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button, Field, Input } from "@/components/ui/form";

/**
 * Settings → AI & SEO → Lab → Execution history: the Draft proposal button and the review form (KAN-218, D-423). Each
 * calls the admin API, which is admin-only and audit-logged; the page is then read again. Nothing here edits a recipe.
 */
function useSend() {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function send(what: string, path: string, method: "POST" | "PATCH", body: unknown) {
    setBusy(what);
    setError("");
    try {
      const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setError([out.error ?? `The request failed (HTTP ${res.status}).`, ...(out.issues ?? []).slice(1)].join(" "));
      router.refresh();
    } catch {
      setError("The request did not reach the site.");
    } finally {
      setBusy("");
    }
  }
  return { busy, error, send };
}

export function LabLearningDraftButton({ problemKey }: { problemKey: string }) {
  const { busy, error, send } = useSend();
  return (
    <div className="space-y-2">
      <Button type="button" variant="secondary" loading={busy === "draft"} onClick={() => send("draft", "/api/admin/lab/learning/proposals", "POST", { problemKey })}>
        Draft proposal
      </Button>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

export function LabLearningReview({ id }: { id: string }) {
  const { busy, error, send } = useSend();
  const [note, setNote] = useState("");
  const path = `/api/admin/lab/learning/proposals/${encodeURIComponent(id)}`;
  return (
    <div className="space-y-2">
      <Field label="Review note" htmlFor={`lab-proposal-note-${id}`} optional hint="Why you accept or reject it; kept with the proposal and in the audit log.">
        <Input id={`lab-proposal-note-${id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} autoComplete="off" />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" loading={busy === "review"} onClick={() => send("review", path, "PATCH", { action: "review", note })}>
          Mark reviewed
        </Button>
        <Button type="button" variant="secondary" loading={busy === "reject"} onClick={() => send("reject", path, "PATCH", { action: "reject", note })}>
          Reject
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
