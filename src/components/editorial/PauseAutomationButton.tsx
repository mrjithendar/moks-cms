"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";

/**
 * The calendar's emergency stop for automatic publishing (D-148): POST /api/admin/editorial/pause. Pausing asks for an
 * optional reason (shown on the calendar); resuming asks to confirm, since held posts that are due then go out.
 */
export function PauseAutomationButton({ paused }: { paused: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    let reason = "";
    if (!paused) {
      const answer = window.prompt("Pause all automatic publishing? Optional reason (shown on the calendar):", "");
      if (answer === null) return;
      reason = answer;
    } else if (!window.confirm("Resume automatic publishing? Posts the automation scheduled that are already due are checked again and published.")) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/editorial/pause", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paused: !paused, reason }) });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? `Request failed (${res.status})`);
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button type="button" variant={paused ? "primary" : "danger"} size="sm" disabled={busy} onClick={toggle}>
        {busy ? "…" : paused ? "Resume automatic publishing" : "Pause automatic publishing"}
      </Button>
      {error && <span role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</span>}
    </span>
  );
}
