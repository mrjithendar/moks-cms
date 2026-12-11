"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button, buttonClass } from "@/components/ui/form";

/** What the page passes down: connections without credentials (lib/calendars/store.ts `Connection`). */
export type ConnectionView = {
  id: string;
  provider: "google" | "microsoft" | "caldav" | "ics";
  providerLabel: string;
  label: string;
  account: string | null;
  calendarId: string | null;
  calendarName: string | null;
  calendarUrl: string | null;
  active: boolean;
  createItems: boolean;
  writable: boolean;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastSyncSummary: Record<string, unknown> | null;
};
type Remote = { id: string; name: string; primary: boolean; readOnly: boolean };
type PlanRow = { title: string; date: string; time: string | null; action: "create" | "update" | "unchanged" | "new_item" | "skip"; note?: string };
type ImportResult = { dryRun: boolean; counts: Record<string, number>; rows: PlanRow[]; errors: string[]; activated: boolean };

const input = "min-h-9 w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";
const ACTION_LABEL: Record<PlanRow["action"], string> = { create: "Add", update: "Update", unchanged: "Already there", new_item: "New item", skip: "Skip" };

async function call<T>(url: string, method: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string; issues?: string[] };
    if (!res.ok) return { ok: false, error: [data.error ?? `Request failed (${res.status}).`, ...(data.issues ?? [])].join(" ") };
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Network error." };
  }
}

function summaryText(s: Record<string, unknown> | null): string {
  if (!s) return "";
  const n = (k: string) => Number(s[k] ?? 0);
  const parts = [
    n("created") && `${n("created")} added`,
    n("updated") && `${n("updated")} updated`,
    n("deleted") && `${n("deleted")} removed`,
    n("movedHere") && `${n("movedHere")} moved in the calendar`,
    n("clearedHere") && `${n("clearedHere")} deleted in the calendar`,
    n("newItems") && `${n("newItems")} new item(s)`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "nothing to change";
}

/** One connected calendar: pick its calendar, make it the editorial calendar, sync, disconnect. */
function ConnectionRow({ c, onMsg }: { c: ConnectionView; onMsg: (m: { ok: boolean; text: string }) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [remote, setRemote] = useState<Remote[] | null>(null);
  const [pick, setPick] = useState(c.calendarId ?? "");

  const act = async (what: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(what);
    const r = await fn();
    setBusy(null);
    onMsg(r.ok ? { ok: true, text: done } : { ok: false, text: r.error ?? "Failed." });
    if (r.ok) router.refresh();
  };

  return (
    <li className="grid gap-3 rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="font-medium text-fg">
            {c.label} {c.active && <span className="ml-1 rounded-full bg-success-soft px-2 py-0.5 text-xs text-success-strong">Editorial calendar</span>}
            {!c.writable && <span className="ml-1 rounded-full bg-surface-muted px-2 py-0.5 text-xs text-fg-muted">Read only</span>}
          </p>
          <p className="text-xs text-fg-subtle">
            {c.providerLabel}
            {c.account ? ` · ${c.account}` : ""}
            {c.calendarName ? ` · calendar: ${c.calendarName}` : c.writable ? " · no calendar picked yet" : ""}
          </p>
          {c.active && (
            <p className="mt-1 text-xs text-fg-subtle">
              {c.lastSyncAt ? `Last sync ${new Date(c.lastSyncAt).toLocaleString()}: ${summaryText(c.lastSyncSummary)}.` : "Not synced yet."}
              {c.lastSyncError && <span className="block text-danger-strong">Last problem: {c.lastSyncError}</span>}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {c.active && (
            <Button size="sm" variant="secondary" loading={busy === "sync"} onClick={() => act("sync", () => call("/api/admin/calendars/sync", "POST", {}), "Synced.")}>
              Sync now
            </Button>
          )}
          {c.writable && !c.active && c.calendarId && (
            <Button size="sm" loading={busy === "use"} onClick={() => act("use", () => call(`/api/admin/calendars/${c.id}`, "PATCH", { active: true }), `The editorial calendar now lives in ${c.calendarName ?? c.label}. Dated items were written there.`)}>
              Use for the editorial calendar
            </Button>
          )}
          {c.active && (
            <Button size="sm" variant="ghost" loading={busy === "stop"} onClick={() => act("stop", () => call(`/api/admin/calendars/${c.id}`, "PATCH", { active: false }), "Stopped. Items keep their dates; nothing syncs until you choose a calendar again.")}>
              Stop using
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            loading={busy === "delete"}
            onClick={() => {
              if (!window.confirm(`Disconnect ${c.label}? Its sign-in is forgotten. Events already written stay in that calendar.`)) return;
              void act("delete", () => call(`/api/admin/calendars/${c.id}`, "DELETE"), "Disconnected.");
            }}
          >
            Disconnect
          </Button>
        </div>
      </div>

      {c.writable && (
        <div className="flex flex-wrap items-end gap-2">
          {remote === null ? (
            <Button
              size="sm"
              variant="secondary"
              loading={busy === "list"}
              onClick={async () => {
                setBusy("list");
                const r = await call<{ calendars: Remote[] }>(`/api/admin/calendars/${c.id}/calendars`, "GET");
                setBusy(null);
                if (r.ok) setRemote(r.data.calendars);
                else onMsg({ ok: false, text: r.error });
              }}
            >
              {c.calendarId ? "Change calendar" : "Pick a calendar"}
            </Button>
          ) : (
            <>
              <label className="grid min-w-64 gap-1 text-xs text-fg-subtle">
                Calendar
                <select className={input} value={pick} onChange={(e) => setPick(e.target.value)}>
                  <option value="">Choose…</option>
                  {remote.map((r) => (
                    <option key={r.id} value={r.id} disabled={r.readOnly}>
                      {r.name}
                      {r.primary ? " (main)" : ""}
                      {r.readOnly ? " (read only)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                size="sm"
                disabled={!pick || pick === c.calendarId}
                loading={busy === "pick"}
                onClick={() => act("pick", () => call(`/api/admin/calendars/${c.id}`, "PATCH", { calendarId: pick, calendarName: remote.find((r) => r.id === pick)?.name ?? "" }), "Calendar saved.")}
              >
                Save
              </Button>
            </>
          )}
          <label className="flex items-center gap-2 text-sm text-fg-muted">
            <input
              type="checkbox"
              checked={c.createItems}
              disabled={busy !== null}
              onChange={(e) => act("items", () => call(`/api/admin/calendars/${c.id}`, "PATCH", { createItems: e.target.checked }), e.target.checked ? "New events you add in this calendar will become editorial items." : "New events in this calendar are left alone.")}
            />
            Events I add in this calendar become editorial items
          </label>
        </div>
      )}
    </li>
  );
}

/** Connect forms (Google, Microsoft 365 / Teams, CalDAV, .ics feed), the connections, and the import. */
export function ConnectedCalendars({ connections, oauth }: { connections: ConnectionView[]; oauth: { google: boolean; microsoft: boolean } }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [dav, setDav] = useState({ url: "", username: "", password: "" });
  const [feed, setFeed] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const writable = connections.filter((c) => c.writable && c.calendarId);
  const [source, setSource] = useState("editorial");
  const [sourceUrl, setSourceUrl] = useState("");
  const [dest, setDest] = useState(writable.find((c) => !c.active)?.id ?? writable[0]?.id ?? "");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [addOther, setAddOther] = useState(false);
  const [activate, setActivate] = useState(true);
  const [plan, setPlan] = useState<ImportResult | null>(null);

  const importBody = (dryRun: boolean) => ({
    source: source === "editorial" ? { kind: "editorial" } : source === "ics" ? { kind: "ics", url: sourceUrl } : { kind: "connection", id: source },
    destinationId: dest,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    addOtherEvents: addOther,
    activate,
    dryRun,
  });
  const runImport = async (dryRun: boolean) => {
    setBusy(dryRun ? "preview" : "import");
    setMsg(null);
    const r = await call<ImportResult>("/api/admin/calendars/import", "POST", importBody(dryRun));
    setBusy(null);
    if (!r.ok) return setMsg({ ok: false, text: r.error });
    setPlan(r.data);
    if (!dryRun) {
      setMsg({ ok: r.data.errors.length === 0, text: r.data.errors.length ? `Imported with ${r.data.errors.length} problem(s); see below.` : `Imported.${r.data.activated ? " The destination is now the editorial calendar." : ""}` });
      router.refresh();
    }
  };
  const resetPlan = () => setPlan(null);

  return (
    <div className="grid gap-6">
      {msg && <Alert tone={msg.ok ? "success" : "error"}>{msg.text}</Alert>}

      <section className="grid gap-3" aria-labelledby="connect-heading">
        <h2 id="connect-heading" className="text-base font-semibold text-fg">Connect a calendar</h2>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="grid content-start gap-2 rounded-lg border border-line p-4">
            <p className="font-medium text-fg">Google Calendar</p>
            <p className="text-sm text-fg-muted">Sign in with Google and allow calendar access. Then pick which calendar holds the editorial dates.</p>
            {oauth.google ? (
              // A plain link (not <Link>): an API route that redirects to the sign-in page of the provider.
              // eslint-disable-next-line @next/next/no-html-link-for-pages
              <a className={buttonClass("primary", "sm")} href="/api/admin/calendars/oauth/start?provider=google">Connect Google Calendar</a>
            ) : (
              <p className="text-xs text-fg-subtle">Not set up on this server yet: it needs a Google OAuth client (GOOGLE_CALENDAR_CLIENT_ID and GOOGLE_CALENDAR_CLIENT_SECRET). See docs/CALENDARS.md.</p>
            )}
          </div>
          <div className="grid content-start gap-2 rounded-lg border border-line p-4">
            <p className="font-medium text-fg">Microsoft 365 (Outlook / Teams)</p>
            <p className="text-sm text-fg-muted">The calendar Teams shows is your Outlook calendar. Sign in with your work, school or personal Microsoft account.</p>
            {oauth.microsoft ? (
              // A plain link (not <Link>): an API route that redirects to the sign-in page of the provider.
              // eslint-disable-next-line @next/next/no-html-link-for-pages
              <a className={buttonClass("primary", "sm")} href="/api/admin/calendars/oauth/start?provider=microsoft">Connect Microsoft 365</a>
            ) : (
              <p className="text-xs text-fg-subtle">Not set up on this server yet: it needs a Microsoft Entra app (MICROSOFT_CALENDAR_CLIENT_ID and MICROSOFT_CALENDAR_CLIENT_SECRET). See docs/CALENDARS.md.</p>
            )}
          </div>
          <form
            className="grid content-start gap-2 rounded-lg border border-line p-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy("dav");
              const r = await call<{ id: string }>("/api/admin/calendars", "POST", { provider: "caldav", ...dav });
              setBusy(null);
              setMsg(r.ok ? { ok: true, text: "Connected. Now pick which calendar to use." } : { ok: false, text: r.error });
              if (r.ok) {
                setDav({ url: "", username: "", password: "" });
                router.refresh();
              }
            }}
          >
            <p className="font-medium text-fg">iCal (CalDAV)</p>
            <p className="text-sm text-fg-muted">Apple iCloud, Fastmail, Nextcloud and other CalDAV calendars. Use an app password, not your main password.</p>
            <label className="grid gap-1 text-xs text-fg-subtle">
              Server address
              <input className={input} required type="url" placeholder="https://caldav.icloud.com" value={dav.url} onChange={(e) => setDav({ ...dav, url: e.target.value })} />
            </label>
            <label className="grid gap-1 text-xs text-fg-subtle">
              User name
              <input className={input} required autoComplete="off" value={dav.username} onChange={(e) => setDav({ ...dav, username: e.target.value })} />
            </label>
            <label className="grid gap-1 text-xs text-fg-subtle">
              App password
              <input className={input} required type="password" autoComplete="new-password" value={dav.password} onChange={(e) => setDav({ ...dav, password: e.target.value })} />
            </label>
            <Button size="sm" type="submit" loading={busy === "dav"}>Connect CalDAV calendar</Button>
          </form>
          <form
            className="grid content-start gap-2 rounded-lg border border-line p-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy("feed");
              const r = await call<{ id: string }>("/api/admin/calendars", "POST", { provider: "ics", url: feed });
              setBusy(null);
              setMsg(r.ok ? { ok: true, text: "Feed added. You can import from it below." } : { ok: false, text: r.error });
              if (r.ok) {
                setFeed("");
                router.refresh();
              }
            }}
          >
            <p className="font-medium text-fg">iCal feed (.ics link)</p>
            <p className="text-sm text-fg-muted">A calendar&apos;s private iCal address. Read only: use it as the source of an import.</p>
            <label className="grid gap-1 text-xs text-fg-subtle">
              Feed address
              <input className={input} required placeholder="https://… or webcal://…" value={feed} onChange={(e) => setFeed(e.target.value)} />
            </label>
            <Button size="sm" variant="secondary" type="submit" loading={busy === "feed"}>Add feed</Button>
          </form>
        </div>
      </section>

      <section className="grid gap-3" aria-labelledby="connected-heading">
        <h2 id="connected-heading" className="text-base font-semibold text-fg">Connected calendars</h2>
        {connections.length === 0 ? (
          <p className="text-sm text-fg-muted">None yet. Connect one above, pick its calendar, then press Use for the editorial calendar.</p>
        ) : (
          <ul className="grid gap-3">
            {connections.map((c) => (
              <ConnectionRow key={c.id} c={c} onMsg={setMsg} />
            ))}
          </ul>
        )}
      </section>

      <section className="grid gap-3" aria-labelledby="import-heading">
        <h2 id="import-heading" className="text-base font-semibold text-fg">Import (switch calendars)</h2>
        <p className="text-sm text-fg-muted">
          Copy the editorial calendar from a source to a destination, for example from Google Calendar to Microsoft 365. Preview first; nothing is written until you press Import, and nothing is deleted from the source.
        </p>
        {writable.length === 0 ? (
          <p className="text-sm text-fg-muted">Connect a destination calendar and pick its calendar first.</p>
        ) : (
          <div className="grid gap-3 rounded-lg border border-line p-4">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="grid gap-1 text-xs text-fg-subtle">
                Source
                <select className={input} value={source} onChange={(e) => { setSource(e.target.value); resetPlan(); }}>
                  <option value="editorial">The editorial items in this CMS</option>
                  {connections.filter((c) => c.calendarId).map((c) => (
                    <option key={c.id} value={c.id}>{c.label}{c.calendarName ? ` · ${c.calendarName}` : ""}</option>
                  ))}
                  <option value="ics">An .ics link…</option>
                </select>
              </label>
              <label className="grid gap-1 text-xs text-fg-subtle">
                Destination
                <select className={input} value={dest} onChange={(e) => { setDest(e.target.value); resetPlan(); }}>
                  {writable.map((c) => (
                    <option key={c.id} value={c.id}>{c.label} · {c.calendarName}</option>
                  ))}
                </select>
              </label>
              {source === "ics" && (
                <label className="grid gap-1 text-xs text-fg-subtle md:col-span-2">
                  .ics link
                  <input className={input} placeholder="https://… or webcal://…" value={sourceUrl} onChange={(e) => { setSourceUrl(e.target.value); resetPlan(); }} />
                </label>
              )}
              <label className="grid gap-1 text-xs text-fg-subtle">
                From (optional, default 30 days ago)
                <input className={input} type="date" value={from} onChange={(e) => { setFrom(e.target.value); resetPlan(); }} />
              </label>
              <label className="grid gap-1 text-xs text-fg-subtle">
                To (optional, default a year ahead)
                <input className={input} type="date" value={to} onChange={(e) => { setTo(e.target.value); resetPlan(); }} />
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              <input type="checkbox" checked={addOther} onChange={(e) => { setAddOther(e.target.checked); resetPlan(); }} />
              Add events the CMS did not write as new editorial items (otherwise they are skipped)
            </label>
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              <input type="checkbox" checked={activate} onChange={(e) => { setActivate(e.target.checked); resetPlan(); }} />
              Then use the destination for the editorial calendar
            </label>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" loading={busy === "preview"} disabled={!dest || (source === "ics" && !sourceUrl)} onClick={() => runImport(true)}>Preview</Button>
              <Button size="sm" loading={busy === "import"} disabled={!plan || !plan.dryRun} onClick={() => runImport(false)}>Import</Button>
            </div>
            {plan && (
              <div className="grid gap-2">
                <p className="text-sm text-fg">
                  {plan.dryRun ? "Preview: " : "Done: "}
                  {plan.counts.create ?? 0} to add, {plan.counts.update ?? 0} to update, {plan.counts.unchanged ?? 0} already there, {plan.counts.new_item ?? 0} new item(s), {plan.counts.skip ?? 0} skipped.
                </p>
                {plan.errors.length > 0 && (
                  <ul className="list-disc pl-5 text-sm text-danger-strong">
                    {plan.errors.map((e) => <li key={e}>{e}</li>)}
                  </ul>
                )}
                {plan.rows.length > 0 && (
                  <div className="max-h-80 overflow-auto rounded-md border border-line">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-surface-muted text-xs text-fg-subtle">
                        <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Title</th><th className="px-3 py-2">Action</th></tr>
                      </thead>
                      <tbody>
                        {plan.rows.map((r, i) => (
                          <tr key={`${r.title}-${r.date}-${i}`} className="border-t border-line">
                            <td className="whitespace-nowrap px-3 py-2 text-fg-muted">{r.date}{r.time ? ` ${r.time}` : ""}</td>
                            <td className="px-3 py-2 text-fg">{r.title}{r.note && <span className="block text-xs text-fg-subtle">{r.note}</span>}</td>
                            <td className="px-3 py-2 text-fg-muted">{ACTION_LABEL[r.action]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
