"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input } from "@/components/ui/form";
import { STUCK_AFTER_HOURS_MAX, STUCK_AFTER_HOURS_MIN, type StuckSettings } from "@/lib/editorial/stuck-policy";

/**
 * Editorial → Editorial Settings → Publishing → Editorial Notifications → Stuck items (D-192): after how many hours an item sitting in a failed or a waiting
 * step is listed on the calendar and its Pipeline, and whether the alert recipients are emailed. Both start off.
 * The email as soon as an item fails (Phase 02, G-OBS-3) starts on.
 */
export function StuckAlertsCard({ initial, recipients }: { initial: StuckSettings; recipients: number }) {
  const router = useRouter();
  const [hours, setHours] = useState(initial.afterHours?.toString() ?? "");
  const [email, setEmail] = useState(initial.email);
  const [failedEmail, setFailedEmail] = useState(initial.failedEmail);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const afterHours = hours.trim() === "" ? null : Number(hours);
      const res = await fetch("/api/admin/editorial/stuck-alerts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ afterHours, email, failedEmail }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved." });
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <Card>
        <fieldset className="space-y-4">
          <legend className="text-base font-semibold text-fg">Stuck items</legend>
          <p className="text-sm text-fg-muted">
            An item counts as stuck when it has sat in a failed step (research, writing, images, validation, publishing) or in a waiting step (researching and writing, images, checks, waiting for review or for your publishing policy, a pending publish request, a scheduled post past its time) for longer than this. Stuck items are listed with the reason and a link in a banner on the Editorial calendar and its Pipeline, and counted in the automation overview.
          </p>
          <Field label="Stuck after (hours)" htmlFor="stuck-hours" optional hint={`${STUCK_AFTER_HOURS_MIN}–${STUCK_AFTER_HOURS_MAX} hours. Empty: off, nothing is listed.`}>
            <Input id="stuck-hours" className="w-40" type="number" inputMode="numeric" min={STUCK_AFTER_HOURS_MIN} max={STUCK_AFTER_HOURS_MAX} step={1} value={hours} onChange={(e) => setHours(e.target.value)} />
          </Field>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} className="mt-1" />
            <span>
              Also email the editorial alert recipients
              <span className="block text-fg-muted">
                Once for each item that becomes stuck, one message listing the new ones, to the draft digest and report recipients (Settings → Email &amp; notifications){recipients ? ` (${recipients} now)` : " (none set yet)"}, through the email provider (Settings → Integrations → Email delivery). Needs a number above.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input type="checkbox" checked={failedEmail} onChange={(e) => setFailedEmail(e.target.checked)} className="mt-1" />
            <span>
              Email as soon as an item fails
              <span className="block text-fg-muted">
                One message when items enter a failed step (research, writing, images, validation, or publishing after its last attempt), with the reason and a link, to the same recipients. Does not need a number above.
              </span>
            </span>
          </label>
        </fieldset>
      </Card>
      {msg && (
        <Alert tone={msg.ok ? "success" : "error"}>
          {msg.text}
          {msg.issues?.length ? (
            <ul className="mt-1 list-disc pl-5">
              {msg.issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      )}
      <SaveBar label={busy ? "Saving…" : "Save stuck items"} what="stuck items" busy={busy} />
    </form>
  );
}
