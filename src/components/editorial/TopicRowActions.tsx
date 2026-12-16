"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";

type Msg = { ok: boolean; text: string; href?: string } | null;

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: { error?: string; issues?: string[]; href?: string; note?: string; draftError?: string; message?: string } }> {
  try {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; href?: string };
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: { error: "Network error." } };
  }
}

const errorText = (d: { error?: string; issues?: string[] }, fallback: string) => [d.error ?? fallback, ...(d.issues ?? [])].join(" ");

function Message({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <span role={msg.ok ? "status" : "alert"} className={`text-xs [overflow-wrap:anywhere] ${msg.ok ? "text-fg-muted" : "text-danger-strong"}`}>
      {msg.text}
      {msg.href && (
        <>
          {" "}
          <a className="underline" href={msg.href}>
            Open the run
          </a>
        </>
      )}
    </span>
  );
}

const input = "min-h-9 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";

/**
 * Topics → Change schedule / Unschedule (D-213, KAN-63) for a topic on the calendar: the calendar item's own schedule
 * route (POST/DELETE /api/admin/seo/calendar/{id}/schedule), so the connected calendar's event moves with it and a
 * ready draft is scheduled to publish then, exactly as on the calendar.
 */
export function TopicSchedule({ calendarId, date, time, today }: { calendarId: string; date: string | null; time: string | null; today: string }) {
  const router = useRouter();
  const [d, setD] = useState(date ?? "");
  const [t, setT] = useState(time ?? "");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const url = `/api/admin/seo/calendar/${calendarId}/schedule`;
  const save = async () => {
    setBusy("save");
    setMsg(null);
    const r = await call(url, "POST", { date: d, time: t || null });
    setBusy(null);
    if (!r.ok) return setMsg({ ok: false, text: errorText(r.data, "Not saved.") });
    setMsg({ ok: true, text: r.data.draftError ?? r.data.note ?? "Saved." });
    router.refresh();
  };
  const clear = async () => {
    if (!window.confirm("Clear this topic's date? A post scheduled from the calendar goes back to draft; the topic stays on the calendar.")) return;
    setBusy("clear");
    setMsg(null);
    const r = await call(url, "DELETE");
    setBusy(null);
    if (!r.ok) return setMsg({ ok: false, text: errorText(r.data, "Not changed.") });
    setMsg({ ok: true, text: "Unscheduled." });
    setD("");
    setT("");
    router.refresh();
  };
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-fg-muted underline">{date ? "Change schedule" : "Schedule"}</summary>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs text-fg-subtle">
          Date
          <input type="date" className={input} min={today} value={d} onChange={(e) => setD(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs text-fg-subtle">
          Time (optional)
          <input type="time" className={input} value={t} onChange={(e) => setT(e.target.value)} />
        </label>
        <Button type="button" size="sm" loading={busy === "save"} disabled={!d} onClick={save}>
          Save date
        </Button>
        {date && (
          <Button type="button" size="sm" variant="ghost" loading={busy === "clear"} onClick={clear}>
            Unschedule
          </Button>
        )}
        <Message msg={msg} />
      </div>
    </details>
  );
}

/**
 * Topics → Regenerate draft (with comments) or Generate draft (D-213): the calendar item's own routes — /improve
 * researches the item again with the comments and revises its draft (D-197), /draft writes the first one.
 */
export function TopicRegenerate({ calendarId, hasDraft }: { calendarId: string; hasDraft: boolean }) {
  const router = useRouter();
  const [comments, setComments] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const run = async () => {
    setBusy(true);
    setMsg(null);
    const r = hasDraft ? await call(`/api/admin/seo/calendar/${calendarId}/improve`, "POST", comments.trim() ? { comments: comments.trim() } : {}) : await call(`/api/admin/seo/calendar/${calendarId}/draft`, "POST");
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: errorText(r.data, "Not started.") });
    setMsg({ ok: true, text: hasDraft ? "Started: the draft is researched again and revised." : "Started: the draft is being written." });
    router.refresh();
  };
  if (!hasDraft) {
    return (
      <span className="inline-flex flex-col gap-1">
        <Button type="button" size="sm" variant="secondary" loading={busy} onClick={run}>
          Generate draft
        </Button>
        <Message msg={msg} />
      </span>
    );
  }
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-fg-muted underline">Regenerate draft</summary>
      <div className="mt-2 grid gap-2">
        <label className="grid gap-1 text-xs text-fg-subtle">
          Comments for the writer (optional)
          <textarea className={`${input} min-h-20 w-full py-2`} maxLength={1500} value={comments} onChange={(e) => setComments(e.target.value)} placeholder="What to change, add or check" />
        </label>
        <span className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" loading={busy} onClick={run}>
            Regenerate
          </Button>
          <Message msg={msg} />
        </span>
      </div>
    </details>
  );
}

/** Topics → Delete (D-213; to the trash since D-220): asks first, saying what goes with a topic on the calendar. */
export function TopicDelete({ id, onCalendar, published = false }: { id: string; onCalendar: boolean; published?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const run = async () => {
    const what = published
      ? "Move this topic to the trash? Its published article goes to the trash too and leaves the site until you restore it (Calendar → Status: Trash, or Posts → Trash)."
      : onCalendar
        ? "Move this topic to the trash? Its calendar entry and its draft go to the trash too (its event leaves the connected calendar). Restore all of it from Calendar → Status: Trash, or Posts → Trash."
        : "Move this topic to the trash? Restore it from Calendar → Status: Trash.";
    if (!window.confirm(what)) return;
    setBusy(true);
    setMsg(null);
    const r = await call(`/api/admin/editorial/topics/${id}`, "POST", { action: "delete" });
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: errorText(r.data, "Not deleted.") });
    router.refresh();
  };
  return (
    <span className="inline-flex flex-col gap-1">
      <Button type="button" size="sm" variant="ghost" loading={busy} onClick={run}>
        Delete
      </Button>
      <Message msg={msg} />
    </span>
  );
}

const DECISION_COPY = {
  reject: { label: "Reject", prompt: "Why is it rejected?", button: "Reject topic", placeholder: "For example: off topic for this site", done: "Rejected." },
  override: { label: "Add anyway", prompt: "Why add it anyway?", button: "Add and schedule", placeholder: "For example: I can test this first-hand", done: "Added: it is being scheduled." },
} as const;

/**
 * Topics → Reject / Add anyway with a reason (D-343): a person overrides validation, and the reason is kept on the topic
 * with what validation had decided, and in the audit log. The route refuses a decision without one.
 */
export function TopicDecision({ id, action, variant = "ghost" }: { id: string; action: "reject" | "override"; variant?: "ghost" | "secondary" }) {
  const router = useRouter();
  const copy = DECISION_COPY[action];
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const run = async () => {
    setBusy(true);
    setMsg(null);
    const r = await call(`/api/admin/editorial/topics/${id}`, "POST", { action, reason: reason.trim() });
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: errorText(r.data, "Not changed.") });
    setMsg({ ok: true, text: copy.done, href: r.data.href });
    setReason("");
    router.refresh();
  };
  return (
    <details className="text-sm">
      <summary className={`cursor-pointer underline ${variant === "secondary" ? "text-fg" : "text-fg-muted"}`}>{copy.label}</summary>
      <div className="mt-2 grid gap-2">
        <label className="grid gap-1 text-xs text-fg-subtle">
          {copy.prompt} (kept with the topic and in the audit log)
          <input className={`${input} w-full`} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={copy.placeholder} />
        </label>
        <span className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant={action === "reject" ? "secondary" : "primary"} loading={busy} disabled={reason.trim().length < 5} onClick={run}>
            {copy.button}
          </Button>
          <Message msg={msg} />
        </span>
      </div>
    </details>
  );
}
