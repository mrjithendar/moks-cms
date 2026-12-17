"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Alert, Button, Field, Input, Textarea } from "@/components/ui/form";

/**
 * Settings → Integrations → LiteLLM → Model and recipe optimisation: the buttons (KAN-220, D-425). Each calls the
 * admin API (admins only, same-origin, audit-logged), then reads the page again. None of them calls a model or starts
 * an evaluation; only Apply (with MODEL_OPT_TRIALS on), Reverse and Stop trials change configuration, each through the
 * family's existing configuration owner.
 */
export function ModelOptAction({
  url,
  method,
  label,
  body = {},
  reason,
  reference,
  variant = "secondary",
}: {
  url: string;
  method: "POST" | "PATCH";
  label: string;
  body?: Record<string, unknown>;
  /** Ask for a reason (sent as `reason`); `required` refuses an empty one. */
  reason?: { label: string; required: boolean };
  /** Ask for a pull request reference, sent under this key. */
  reference?: { key: "changeRef" | "revertRef"; label: string };
  variant?: "primary" | "secondary" | "danger";
}) {
  const router = useRouter();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [why, setWhy] = useState("");
  const [ref, setRef] = useState("");
  async function run() {
    setBusy(true);
    setError("");
    try {
      const payload = { ...body, ...(reason ? { reason: why } : {}), ...(reference && ref.trim() ? { [reference.key]: ref.trim() } : {}) };
      const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const out = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setError([out.error ?? `The request failed (HTTP ${res.status}).`, ...(out.issues ?? [])].join(" "));
      else {
        setWhy("");
        setRef("");
      }
      router.refresh();
    } catch {
      setError("The request did not reach the site.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      {reason && (
        <Field label={reason.label} htmlFor={`${id}-reason`} optional={!reason.required}>
          <Textarea id={`${id}-reason`} rows={2} maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} />
        </Field>
      )}
      {reference && (
        <Field label={reference.label} htmlFor={`${id}-ref`}>
          <Input id={`${id}-ref`} maxLength={300} value={ref} onChange={(e) => setRef(e.target.value)} />
        </Field>
      )}
      <Button type="button" variant={variant} loading={busy} disabled={reason?.required === true && why.trim().length < 5} onClick={run}>
        {label}
      </Button>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
