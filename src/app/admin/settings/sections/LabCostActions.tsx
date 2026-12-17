"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button } from "@/components/ui/form";

/**
 * Settings → AI & SEO → Lab → Before approval: the Record forecast button (KAN-219, D-424). It calls the admin API,
 * which is admin-only and audit-logged, then reads the page again. It approves, reserves and spends nothing.
 */
export function LabCostRecordForecast({ experimentId, config }: { experimentId: string; config: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function record() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/lab/costs/experiments/${encodeURIComponent(experimentId)}/forecast`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ config }) });
      const out = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) setError(out.error ?? `The request failed (HTTP ${res.status}).`);
      router.refresh();
    } catch {
      setError("The request did not reach the site.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <Button type="button" variant="secondary" loading={busy} onClick={record}>
        Record forecast
      </Button>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
