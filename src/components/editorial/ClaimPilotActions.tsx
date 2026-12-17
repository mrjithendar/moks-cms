"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button } from "@/components/ui/form";

/**
 * KAN-238: the claim verification pilot's buttons on a draft's review page. Opt in (or Verify again) starts
 * claim_verification_flow; End pilot for this draft takes it out of the pilot, so it can be published again under the
 * usual rules. Neither edits, approves or publishes the draft.
 */
export function ClaimPilotActions({ draftId, enabled, eligible, optedIn }: { draftId: string; enabled: boolean; eligible: boolean; optedIn: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<null | "verify" | "end">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const url = `/api/admin/seo/drafts/${draftId}/claim-verification`;

  async function call(kind: "verify" | "end") {
    if (kind === "verify" && !optedIn && !window.confirm("Opt this draft into the claim verification pilot? Its claims are checked against the knowledge base, and it cannot be published until you end its pilot.")) return;
    if (kind === "end" && !window.confirm("End the pilot for this draft? Its results are kept, and it can be published again under the usual rules.")) return;
    setBusy(kind);
    setMsg(null);
    try {
      const res = await fetch(url, { method: kind === "verify" ? "POST" : "DELETE", headers: { "Content-Type": "application/json" } });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status}).` });
      else setMsg({ ok: true, text: kind === "verify" ? (data.message ?? "Checking the draft's claims.") : "The pilot for this draft has ended. Its results are kept." });
      router.refresh();
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {enabled && eligible && !optedIn && (
          <Button type="button" disabled={busy !== null} loading={busy === "verify"} onClick={() => call("verify")}>
            Opt in to the pilot
          </Button>
        )}
        {enabled && optedIn && (
          <Button type="button" variant="secondary" disabled={busy !== null} loading={busy === "verify"} onClick={() => call("verify")}>
            Verify again
          </Button>
        )}
        {optedIn && (
          <Button type="button" variant="secondary" disabled={busy !== null} loading={busy === "end"} onClick={() => call("end")}>
            End pilot for this draft
          </Button>
        )}
      </div>
      {msg && <Alert tone={msg.ok ? "success" : "error"}>{msg.text}</Alert>}
    </div>
  );
}
