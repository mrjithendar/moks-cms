"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button } from "@/components/ui/form";

/**
 * Settings → AI & SEO → Lab → Execution targets: probe, enable or disable, maintenance on or off (KAN-192, D-406).
 * Each button calls the admin API, which is admin-only and audit-logged; the page is then read again.
 */
export function LabTargetActions({ id, enabled, maintenance, supported }: { id: string; enabled: boolean; maintenance: boolean; supported: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function send(what: string, path: string, method: "POST" | "PATCH", body: unknown) {
    setBusy(what);
    setError("");
    try {
      const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) {
        const out = (await res.json().catch(() => ({}))) as { error?: string };
        setError(out.error ?? `The request failed (HTTP ${res.status}).`);
      }
      router.refresh();
    } catch {
      setError("The request did not reach the site.");
    } finally {
      setBusy("");
    }
  }

  const base = `/api/admin/lab/targets/${encodeURIComponent(id)}`;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" loading={busy === "probe"} onClick={() => send("probe", `${base}/probe`, "POST", {})}>
          Probe
        </Button>
        {supported && (
          <>
            <Button type="button" variant="secondary" loading={busy === "enabled"} onClick={() => send("enabled", base, "PATCH", { enabled: !enabled })}>
              {enabled ? "Disable" : "Enable"}
            </Button>
            <Button type="button" variant="secondary" loading={busy === "maintenance"} onClick={() => send("maintenance", base, "PATCH", { maintenance: !maintenance })}>
              {maintenance ? "End maintenance" : "Maintenance"}
            </Button>
          </>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
