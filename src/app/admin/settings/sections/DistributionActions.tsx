"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button, Field, Input, Select, Textarea } from "@/components/ui/form";

/**
 * Editorial settings → Promotion → Distribution: client buttons and forms (KAN-224, D-429). Each calls the admin API
 * (/api/admin/seo/distribution), which is admin-only, same-origin and audit-logged; the page is then read again.
 */
const API = "/api/admin/seo/distribution";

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

export function DistributionSwitches({ paused }: { paused: boolean }) {
  const { busy, error, note, setNote, send } = useSend();
  const [reason, setReason] = useState("");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Button type="button" variant={paused ? "primary" : "secondary"} loading={busy === "pause"} onClick={() => send("pause", API, "PUT", { paused: !paused })}>
          {paused ? "Resume dispatch" : "Pause dispatch"}
        </Button>
        <Field label="Rollback reason" htmlFor="dist-rollback-reason">
          <Input id="dist-rollback-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </Field>
        <Button
          type="button"
          variant="ghost"
          loading={busy === "rollback"}
          disabled={reason.trim().length < 3}
          onClick={async () => {
            const out = (await send("rollback", API, "POST", { action: "rollback", reason })) as { result?: { cancelled: number; flagged: number } } | null;
            if (out?.result) setNote(`Dispatch paused. ${out.result.cancelled} unsent cancelled, ${out.result.flagged} already sent flagged for follow-up. Receipts are kept.`);
          }}
        >
          Pause and cancel unsent
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      {note && <Alert tone="info">{note}</Alert>}
    </div>
  );
}

export function DistributionPreviewForm({ articles, channels }: { articles: { id: string; title: string }[]; channels: { id: string; label: string; audiences: string[] }[] }) {
  const { busy, error, send } = useSend();
  const [postId, setPostId] = useState(articles[0]?.id ?? "");
  const [channel, setChannel] = useState(channels[0]?.id ?? "");
  const [audience, setAudience] = useState("");
  const [scheduleAt, setScheduleAt] = useState("");
  const audiences = channels.find((c) => c.id === channel)?.audiences ?? [];
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        await send("preview", `${API}/deliveries`, "POST", { postId, channel, ...(audience ? { audience } : {}), ...(scheduleAt ? { scheduleAt: new Date(scheduleAt).toISOString() } : {}) });
      }}
    >
      <Field label="Published article" htmlFor="dist-post">
        <Select id="dist-post" value={postId} onChange={(e) => setPostId(e.target.value)}>
          {articles.map((a) => (
            <option key={a.id} value={a.id}>{a.title}</option>
          ))}
        </Select>
      </Field>
      <Field label="Channel" htmlFor="dist-channel">
        <Select id="dist-channel" value={channel} onChange={(e) => { setChannel(e.target.value); setAudience(""); }}>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>{c.label}</option>
          ))}
        </Select>
      </Field>
      <Field label="Audience" htmlFor="dist-audience" hint={audiences.length ? `One of: ${audiences.join(", ")}` : "GitHub: the issue to post on, as issue:<number>."}>
        <Input id="dist-audience" value={audience} placeholder={audiences[0] ?? "issue:1"} onChange={(e) => setAudience(e.target.value)} />
      </Field>
      <Field label="Send at" htmlFor="dist-schedule" hint="Empty: as soon as it is approved.">
        <Input id="dist-schedule" type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} />
      </Field>
      <div className="sm:col-span-2">
        <Button type="submit" variant="secondary" loading={busy === "preview"} disabled={!postId || !channel}>
          Prepare preview
        </Button>
        {error && <Alert>{error}</Alert>}
      </div>
    </form>
  );
}

export function DistributionDeliveryActions({ id, status, digest, title, body, alt, reconcilable }: { id: string; status: string; digest: string; title: string | null; body: string; alt: string | null; reconcilable: boolean }) {
  const { busy, error, send } = useSend();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(body);
  const [head, setHead] = useState(title ?? "");
  const [altText, setAltText] = useState(alt ?? "");
  const [url, setUrl] = useState("");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {status === "draft" && (
          <Button type="button" variant="secondary" loading={busy === "approve"} onClick={() => send("approve", `${API}/deliveries`, "PATCH", { action: "approve", id, digest })}>
            Approve this exact post
          </Button>
        )}
        {["draft", "approved", "retry", "parked"].includes(status) && (
          <>
            <Button type="button" variant="ghost" onClick={() => setEditing(!editing)}>Edit</Button>
            <Button type="button" variant="ghost" loading={busy === "cancel"} onClick={() => send("cancel", `${API}/deliveries`, "PATCH", { action: "cancel", ids: [id] })}>
              Cancel
            </Button>
          </>
        )}
        {status === "ambiguous" && (
          <>
            {reconcilable && (
              <Button type="button" variant="secondary" loading={busy === "lookup"} onClick={() => send("lookup", `${API}/deliveries`, "PATCH", { action: "reconcile", id, useLookup: true })}>
                Ask the provider
              </Button>
            )}
            <Input aria-label="Address of the post, if it went out" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} className="max-w-64" />
            <Button type="button" variant="secondary" loading={busy === "sent"} onClick={() => send("sent", `${API}/deliveries`, "PATCH", { action: "reconcile", id, outcome: "sent", ...(url ? { providerUrl: url } : {}) })}>
              It was sent
            </Button>
            <Button type="button" variant="ghost" loading={busy === "not_sent"} onClick={() => send("not_sent", `${API}/deliveries`, "PATCH", { action: "reconcile", id, outcome: "not_sent" })}>
              It was not sent
            </Button>
          </>
        )}
      </div>
      {editing && (
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await send("edit", `${API}/deliveries`, "PATCH", { action: "edit", id, body: text, ...(title !== null ? { title: head } : {}), ...(alt !== null ? { mediaAlt: altText } : {}) })) setEditing(false);
          }}
        >
          {title !== null && (
            <Field label="Title" htmlFor={`dist-title-${id}`}>
              <Input id={`dist-title-${id}`} value={head} onChange={(e) => setHead(e.target.value)} />
            </Field>
          )}
          <Field label="Text" htmlFor={`dist-body-${id}`} hint="Saving makes a new version: an approval of the old one no longer counts.">
            <Textarea id={`dist-body-${id}`} rows={5} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          {alt !== null && (
            <Field label="Image alternative text" htmlFor={`dist-alt-${id}`}>
              <Input id={`dist-alt-${id}`} value={altText} onChange={(e) => setAltText(e.target.value)} />
            </Field>
          )}
          <Button type="submit" variant="secondary" loading={busy === "edit"}>Save</Button>
        </form>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

export function DistributionResume({ channel, label }: { channel: string; label: string }) {
  const { busy, error, send } = useSend();
  return (
    <span className="inline-flex flex-col gap-1">
      <Button type="button" variant="secondary" loading={busy === "resume"} onClick={() => send("resume", `${API}/deliveries`, "PATCH", { action: "resume", channel })}>
        Resume {label}
      </Button>
      {error && <Alert>{error}</Alert>}
    </span>
  );
}

export function DistributionFollowUp({ id }: { id: string }) {
  const { busy, error, send } = useSend();
  const [note, setNote] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="What was done" value={note} onChange={(e) => setNote(e.target.value)} className="max-w-64" />
      <Button type="button" variant="ghost" loading={busy === "done"} disabled={note.trim().length < 3} onClick={() => send("done", `${API}/deliveries`, "PATCH", { action: "follow_up_done", id, note })}>
        Mark followed up
      </Button>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

export function DistributionSuppressForm() {
  const { busy, error, note, setNote, send } = useSend();
  const [list, setList] = useState("");
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const recipients = list.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
        const out = (await send("suppress", `${API}/deliveries`, "PATCH", { action: "suppress", recipients })) as { result?: { added: number } } | null;
        if (out?.result) {
          setNote(`${out.result.added} added to the suppression list.`);
          setList("");
        }
      }}
    >
      <Field label="Suppress newsletter recipients" htmlFor="dist-suppress" hint="Addresses or Mailchimp member hashes, one per line. Only the hash is kept.">
        <Textarea id="dist-suppress" rows={3} value={list} onChange={(e) => setList(e.target.value)} className="font-mono text-xs" />
      </Field>
      <Button type="submit" variant="ghost" loading={busy === "suppress"} disabled={!list.trim()}>
        Suppress
      </Button>
      {error && <Alert>{error}</Alert>}
      {note && <Alert tone="info">{note}</Alert>}
    </form>
  );
}
