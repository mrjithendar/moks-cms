"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input, Textarea } from "@/components/ui/form";
import { POLICY_LABELS, PUBLISHING_POLICIES, type EditorialSettings, type PublishingPolicy } from "@/lib/editorial/policy";

const POLICY_HELP: Record<PublishingPolicy, string> = {
  auto: "A validated draft with its cover is scheduled in the next free slot your limits allow, and published then without anyone pressing a button. Time-sensitive news goes first.",
  approval: "A validated draft gets a proposed date and time. Nothing is published until a person reviews it and presses Schedule.",
  drafts: "Drafts and covers are written and checked. Nothing is scheduled or proposed: a person schedules each one.",
};

const numberOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

/** The fields of each half of the form (D-310): Publishing → policy and approval; Ranking and Scheduling → slots and limits. */
export type PublishingPart = "policy" | "schedule";

/**
 * The saved document with one half of the form replaced: the other half is taken from what is saved now, read just
 * before the save, so saving one half never puts back an older value of the other.
 */
export function mergePublishingPart(saved: EditorialSettings, part: PublishingPart, mine: Partial<EditorialSettings>): Record<string, unknown> {
  const base = {
    policy: saved.policy,
    requireApproval: saved.requireApproval,
    paused: saved.paused,
    pauseReason: saved.pauseReason,
    pauseStopsWork: saved.pauseStopsWork,
    limits: saved.limits,
    times: saved.times,
    preparation: saved.preparation,
  };
  if (part === "policy") return { ...base, policy: mine.policy ?? null, requireApproval: mine.requireApproval ?? base.requireApproval, paused: mine.paused ?? base.paused, pauseReason: mine.pauseReason ?? base.pauseReason, pauseStopsWork: mine.pauseStopsWork ?? base.pauseStopsWork };
  return { ...base, limits: mine.limits ?? base.limits, times: mine.times ?? base.times, preparation: mine.preparation ?? base.preparation };
}

/**
 * The publishing policy (never chosen: nothing is scheduled automatically), the emergency pause, the publishing limits
 * and times, and the preparation lead (D-148). Every number starts empty; empty means no limit. Saved through PUT
 * /api/admin/editorial/settings (admins, audit-logged). `part` (D-310, Editorial Settings): draw and save one half only,
 * policy and pause (Publishing) or slots and limits (Ranking and Scheduling); without it, the whole form.
 */
export function EditorialPublishingCard({ initial, timeZone, part }: { initial: EditorialSettings; timeZone: string; part?: PublishingPart }) {
  const showPolicy = part !== "schedule";
  const showSchedule = part !== "policy";
  const router = useRouter();
  const [policy, setPolicy] = useState<PublishingPolicy | null>(initial.policy);
  const [requireApproval, setRequireApproval] = useState(initial.requireApproval);
  const [paused, setPaused] = useState(initial.paused);
  const [pauseReason, setPauseReason] = useState(initial.pauseReason);
  const [pauseStopsWork, setPauseStopsWork] = useState(initial.pauseStopsWork);
  const [perDay, setPerDay] = useState(initial.limits.perDay?.toString() ?? "");
  const [perWeek, setPerWeek] = useState(initial.limits.perWeek?.toString() ?? "");
  const [minGap, setMinGap] = useState(initial.limits.minGapMinutes?.toString() ?? "");
  const [times, setTimes] = useState(initial.times.join(", "));
  const [lead, setLead] = useState(initial.preparation.leadHours?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const whole = {
        policy,
        requireApproval,
        paused,
        pauseReason,
        pauseStopsWork,
        limits: { perDay: numberOrNull(perDay), perWeek: numberOrNull(perWeek), minGapMinutes: numberOrNull(minGap) },
        times: times
          .split(/[\s,]+/)
          .map((t) => t.trim())
          .filter(Boolean),
        preparation: { leadHours: numberOrNull(lead) },
      };
      let body: Record<string, unknown> = whole;
      if (part) {
        const now = await fetch("/api/admin/editorial/settings", { cache: "no-store" });
        const data = (await now.json().catch(() => ({}))) as { settings?: EditorialSettings };
        if (!now.ok || !data.settings) {
          setMsg({ ok: false, text: `Could not read the saved settings (${now.status}); nothing was saved.` });
          return;
        }
        body = mergePublishingPart(data.settings, part, whole);
      }
      const res = await fetch("/api/admin/editorial/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) {
        setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
        return;
      }
      setMsg({ ok: true, text: "Saved. The editorial tick applies it within a minute." });
      router.refresh();
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-6">
      {showPolicy && (
      <>
      <Card>
        <fieldset className="space-y-3">
          <legend className="text-base font-semibold text-fg">Publishing policy</legend>
          <p className="text-sm text-fg-muted">
            What happens to a calendar item once its draft and cover image pass every check. {policy === null && <strong className="text-fg">Not chosen yet: nothing is scheduled or published automatically.</strong>}
          </p>
          {PUBLISHING_POLICIES.map((p) => (
            <label key={p} className="flex items-start gap-3 rounded-lg border border-line p-3 text-sm has-[:checked]:border-accent">
              <input type="radio" name="policy" value={p} checked={policy === p} onChange={() => setPolicy(p)} className="mt-1" />
              <span>
                <span className="block font-medium text-fg">{POLICY_LABELS[p]}</span>
                <span className="block text-fg-muted">{POLICY_HELP[p]}</span>
              </span>
            </label>
          ))}
          {policy !== null && (
            <button type="button" className="text-sm text-fg-muted underline" onClick={() => setPolicy(null)}>
              Clear the choice (nothing is scheduled automatically)
            </button>
          )}
          <label className="flex items-start gap-3 border-t border-line pt-3 text-sm">
            <input type="checkbox" checked={requireApproval} onChange={(e) => setRequireApproval(e.target.checked)} className="mt-1" />
            <span>
              <span className="block font-medium text-fg">Require a person&apos;s approval to publish</span>
              <span className="block text-fg-muted">
                On: a calendar post is scheduled and published only once an admin approved it as it is (Approve on the Pipeline, Schedule, or Publish in the editor); an edit after the approval asks for a new one. Off: Fully automated publishing schedules validated drafts without an approval. The topic validation and every check still apply either way.
              </span>
            </span>
          </label>
        </fieldset>
      </Card>

      <Card>
        <fieldset className="space-y-3">
          <legend className="text-base font-semibold text-fg">Emergency pause</legend>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} className="mt-1" />
            <span>
              <span className="block font-medium text-fg">Pause all automatic publishing</span>
              <span className="block text-fg-muted">Nothing is scheduled automatically, and posts the automation scheduled are not published when their time comes. They go out after you resume, once checked again. Posts a person scheduled are not affected.</span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={pauseStopsWork} onChange={(e) => setPauseStopsWork(e.target.checked)} className="mt-1" />
            <span>
              <span className="block font-medium text-fg">While paused, also stop writing and images</span>
              <span className="block text-fg-muted">No draft starts on its own (preparation time, news topics, content ideas) and no image is generated, so nothing spends model budget. Those items wait and are written after you resume. Generate draft and the other buttons still work.</span>
            </span>
          </label>
          {paused && (
            <Field label="Reason" htmlFor="pause-reason" optional hint="Shown on the calendar.">
              <Textarea id="pause-reason" rows={2} maxLength={300} value={pauseReason} onChange={(e) => setPauseReason(e.target.value)} />
            </Field>
          )}
          {initial.paused && initial.pausedAt && (
            <p className="text-xs text-fg-subtle">
              Paused since {new Date(initial.pausedAt).toLocaleString("en-GB", { timeZone })}
              {initial.pausedBy ? ` by ${initial.pausedBy}` : ""}.
            </p>
          )}
        </fieldset>
      </Card>
      </>
      )}

      {showSchedule && (
      <>
      <Card>
        <fieldset className="space-y-4">
          <legend className="text-base font-semibold text-fg">Publishing limits and times</legend>
          <p className="text-sm text-fg-muted">
            Used when the automation picks or proposes a time. Every field is optional: empty means no limit. Days, weeks and times are in the site&apos;s time zone ({timeZone}). Posts a person schedules count towards the limits but are never refused.
          </p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Articles per day" htmlFor="per-day" optional>
              <Input id="per-day" type="number" inputMode="numeric" min={1} max={200} value={perDay} onChange={(e) => setPerDay(e.target.value)} />
            </Field>
            <Field label="Articles per week" htmlFor="per-week" optional hint="Monday to Sunday.">
              <Input id="per-week" type="number" inputMode="numeric" min={1} max={1000} value={perWeek} onChange={(e) => setPerWeek(e.target.value)} />
            </Field>
            <Field label="Minutes between articles" htmlFor="min-gap" optional>
              <Input id="min-gap" type="number" inputMode="numeric" min={1} max={10080} value={minGap} onChange={(e) => setMinGap(e.target.value)} />
            </Field>
          </div>
          <Field label="Publishing times" htmlFor="times" optional hint="24-hour times separated by commas, e.g. 08:30, 17:00. Empty: any time.">
            <Input id="times" value={times} onChange={(e) => setTimes(e.target.value)} placeholder="HH:MM, HH:MM" />
          </Field>
        </fieldset>
      </Card>

      <Card>
        <fieldset className="space-y-3">
          <legend className="text-base font-semibold text-fg">Preparation</legend>
          <Field label="Start writing this many hours before publication" htmlFor="lead" optional hint="Empty: a dated item is written as soon as it has its date. Time-sensitive news is always written at once.">
            <Input id="lead" type="number" inputMode="numeric" min={1} max={720} value={lead} onChange={(e) => setLead(e.target.value)} />
          </Field>
        </fieldset>
      </Card>
      </>
      )}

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
      <SaveBar label={busy ? "Saving…" : part === "schedule" ? "Save slots and limits" : part === "policy" ? "Save publishing policy" : "Save publishing settings"} what="publishing" busy={busy} />
    </form>
  );
}
