import { LocalTime } from "@/components/LocalTime";
import { ConfirmForm } from "@/components/admin/ConfirmForm";
import { Flash, type FlashParams } from "@/components/admin/Flash";
import { AdminHeader, StatusPill } from "@/components/admin/ui";
import { Button, buttonClass } from "@/components/ui/form";
import { adminActor } from "@/lib/admin";
import { MESSAGE_VIEWS, viewTitle } from "@/lib/admin-views";
import { inbox, updateMessage } from "@/lib/contact";
import { ENQUIRY_LABELS, type EnquiryKind } from "@/lib/hire-me";
import { flash } from "@/lib/flash";
import { requireRole } from "@/lib/session";

export const metadata = { title: "Messages" };

async function act(form: FormData) {
  "use server";
  const actor = await adminActor();
  const back = `/admin/messages?status=${String(form.get("back") ?? "all")}`;
  await flash(back, async () => {
    await updateMessage(actor, String(form.get("id")), String(form.get("action")) as "read" | "new" | "archived" | "delete");
    return "Updated.";
  });
}

export default async function MessagesPage({ searchParams }: { searchParams: FlashParams }) {
  await requireRole("admin");
  const sp = await searchParams;
  const status = (["new", "read", "archived", "all", "enquiries"] as const).find((s) => s === sp.status) ?? "all";
  const rows = await inbox(status);
  return (
    <>
      <AdminHeader title={status === "all" ? "Messages" : `Messages · ${viewTitle(MESSAGE_VIEWS, status)}`} description="Contact-form messages and Hire me enquiries, stored in the database. Pick a filter under Messages in the menu." />
      <Flash ok={sp.ok} error={sp.error} />
      {/* One box, a divided row per message (UI plan phase 5, D-336), new ones open. */}
      {rows.length === 0 ? (
        <p className="text-sm text-fg-muted">No messages.</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface shadow-sm">
          {rows.map((m) => (
            <li key={m.id}>
              <details open={m.status === "new"} className="group">
                <summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-surface-muted [&::-webkit-details-marker]:hidden">
                  <span className="flex min-w-0 flex-wrap items-center gap-2 font-semibold text-fg [overflow-wrap:anywhere]">
                    {m.kind && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent-text">{ENQUIRY_LABELS[m.kind as EnquiryKind] ?? m.kind}</span>}
                    {m.subject}
                  </span>
                  <span className="flex items-center gap-2 text-sm text-fg-muted"><StatusPill status={m.status} />{<LocalTime iso={m.createdAt.toISOString()} />}</span>
                </summary>
                <div className="px-4 pb-4">
                  <p className="text-sm text-fg-muted [overflow-wrap:anywhere]">From {m.name} &lt;{m.email}&gt;</p>
                  {m.details && (m.details.company || m.details.budget || m.details.timeline) && (
                    <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm text-fg-muted">
                      {m.details.company && <div><dt className="inline font-semibold">Company: </dt><dd className="inline">{m.details.company}</dd></div>}
                      {m.details.budget && <div><dt className="inline font-semibold">Budget: </dt><dd className="inline">{m.details.budget}</dd></div>}
                      {m.details.timeline && <div><dt className="inline font-semibold">Timeline: </dt><dd className="inline">{m.details.timeline}</dd></div>}
                    </dl>
                  )}
                  <p className="mt-3 whitespace-pre-line break-words text-fg">{m.message}</p>
                  <ConfirmForm action={act} className="mt-4 flex flex-wrap gap-2">
                    <input type="hidden" name="id" value={m.id} />
                    <input type="hidden" name="back" value={status} />
                    <a href={`mailto:${m.email}?subject=${encodeURIComponent("Re: " + m.subject)}`} className={buttonClass()}>Reply by email</a>
                    {m.status === "new" && <Button type="submit" name="action" value="read" variant="secondary">Mark read</Button>}
                    {m.status !== "new" && <Button type="submit" name="action" value="new" variant="secondary">Mark unread</Button>}
                    {m.status !== "archived" && <Button type="submit" name="action" value="archived" variant="secondary">Archive</Button>}
                    <Button type="submit" name="action" value="delete" variant="ghost" data-confirm="Delete this message for good?">Delete</Button>
                  </ConfirmForm>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
