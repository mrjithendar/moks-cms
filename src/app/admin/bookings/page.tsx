import Link from "@/components/admin/AdminLink";
import { ConfirmForm } from "@/components/admin/ConfirmForm";
import { LocalTime } from "@/components/LocalTime";
import { Flash, type FlashParams } from "@/components/admin/Flash";
import { SettingsElsewhere } from "@/components/admin/SettingsParts";
import { AdminHeader, StatusPill } from "@/components/admin/ui";
import { Button, buttonClass } from "@/components/ui/form";
import { adminActor } from "@/lib/admin";
import { BOOKING_VIEWS, viewTitle } from "@/lib/admin-views";
import { deleteBooking, listBookings, type BookingFilter } from "@/lib/calcom";
import { flash } from "@/lib/flash";
import { effectiveEnv } from "@/lib/runtime-settings";
import { settingsHref } from "@/lib/settings-areas";
import { requireRole } from "@/lib/session";

export const metadata = { title: "Bookings" };

const FILTERS: BookingFilter[] = ["upcoming", "past", "cancelled", "all"];

async function act(form: FormData) {
  "use server";
  const actor = await adminActor();
  const back = `/admin/bookings?status=${String(form.get("back") ?? "upcoming")}`;
  await flash(back, async () => {
    await deleteBooking(actor, String(form.get("id")));
    return "Removed from this list (the booking in Cal.com is unchanged).";
  });
}

export default async function BookingsPage({ searchParams }: { searchParams: FlashParams }) {
  await requireRole("admin");
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f === sp.status) ?? "upcoming";
  const [rows, env] = await Promise.all([listBookings(filter), effectiveEnv()]);
  return (
    <>
      <AdminHeader title={filter === "upcoming" ? "Bookings" : `Bookings · ${viewTitle(BOOKING_VIEWS, filter)}`} description="Meetings booked through Cal.com from the Hire me page, received by webhook. Manage, reschedule or cancel them in Cal.com. Pick a filter under Bookings in the menu." />
      <Flash ok={sp.ok} error={sp.error} />
      {/* The notice keeps its distance from the list, and the bookings are one box of divided rows (UI plan phase 5, D-336). */}
      {!env.CAL_WEBHOOK_SECRET && (
        <p className="mb-4 rounded-xl border border-line bg-surface-muted px-4 py-3 text-sm text-fg-muted">
          Not connected yet. Add the webhook secret in <Link href={settingsHref("calcom")} className="link">Settings → Integrations → Cal.com</Link>, which also
          shows the subscriber URL to give Cal.com.
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-sm text-fg-muted">No bookings.</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface shadow-sm">
          {rows.map((b) => (
            <li key={b.id} className="px-4 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-fg [overflow-wrap:anywhere]">{b.title || b.eventType || "Booking"}</span>
                <span className="flex items-center gap-2 text-sm text-fg-muted">
                  <StatusPill status={b.status} />
                  {b.startTime && <LocalTime iso={b.startTime.toISOString()} />}
                </span>
              </div>
              <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm text-fg-muted sm:grid-cols-2">
                {b.attendeeName && <div className="[overflow-wrap:anywhere]"><dt className="inline font-semibold">With: </dt><dd className="inline">{b.attendeeName} {b.attendeeEmail && <>&lt;{b.attendeeEmail}&gt;</>}</dd></div>}
                {b.attendeeTimeZone && <div><dt className="inline font-semibold">Their time zone: </dt><dd className="inline">{b.attendeeTimeZone}</dd></div>}
                {b.eventType && <div><dt className="inline font-semibold">Event: </dt><dd className="inline">{b.eventType}</dd></div>}
                {b.location && <div><dt className="inline font-semibold">Location: </dt><dd className="inline break-all">{b.location}</dd></div>}
                {b.cancellationReason && <div className="sm:col-span-2"><dt className="inline font-semibold">Reason: </dt><dd className="inline">{b.cancellationReason}</dd></div>}
              </dl>
              {b.notes && <p className="mt-3 whitespace-pre-line break-words text-fg">{b.notes}</p>}
              <ConfirmForm action={act} className="mt-3 flex flex-wrap gap-2" confirm="Remove this booking from the list?">
                <input type="hidden" name="id" value={b.id} />
                <input type="hidden" name="back" value={filter} />
                {b.attendeeEmail && (
                  <a href={`mailto:${b.attendeeEmail}?subject=${encodeURIComponent("Re: " + (b.title || "our call"))}`} className={buttonClass("primary", "sm")}>Email</a>
                )}
                <Button type="submit" variant="ghost" size="sm">Remove from list</Button>
              </ConfirmForm>
            </li>
          ))}
        </ul>
      )}
      <SettingsElsewhere href={settingsHref("calcom")}>the Cal.com webhook secret is in Settings → Integrations → Cal.com.</SettingsElsewhere>
    </>
  );
}
