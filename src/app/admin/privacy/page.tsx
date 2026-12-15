import Link from "@/components/admin/AdminLink";
import { AdminHeader, Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { FRESH_SESSION_SECONDS } from "@/lib/auth";
import { formatDateTime } from "@/lib/dates";
import { INVENTORY } from "@/lib/privacy/inventory";
import { listPrivacyRequests } from "@/lib/privacy/service";
import { isFreshSession, requireRole } from "@/lib/session";
import { EraseForPerson, ExportForPerson } from "./PrivacyTools";

export const metadata = { title: "Privacy requests" };
export const dynamic = "force-dynamic";

const kept = INVENTORY.filter((e) => e.erasure === "kept").map((e) => e.table);

export default async function PrivacyRequestsPage() {
  const me = await requireRole("admin");
  const requests = await listPrivacyRequests();
  const back = requests.filter((r) => r.backAfterRestore);
  return (
    <>
      <AdminHeader
        title="Privacy requests"
        description="Personal-data exports and erasures: the ones people ran from their account settings, and the ones you run for someone who asked you. The exported data itself is never stored; this list and the audit log record that it happened."
      />
      {back.length > 0 && (
        <div className="mb-6 rounded-xl border border-warning-line bg-warning-soft px-4 py-3 text-sm text-warning-strong">
          {back.length === 1 ? "An erased account exists again" : `${back.length} erased accounts exist again`}, probably from a restored backup made before the erasure. Erase{" "}
          {back.length === 1 ? "it" : "them"} again below: {back.map((r) => r.person).join(", ")}.
        </div>
      )}
      <div className="mb-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="text-base font-semibold text-fg">Export a person&apos;s data</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Everything stored about an email address, as one JSON file: the account (if there is one), sign-ins, comments, likes, bookings, payments and invoices
            addressed to it, messages and Python practice data. It downloads to your computer and is not kept on the server.
          </p>
          <div className="mt-4">
            <ExportForPerson />
          </div>
        </Card>
        <Card>
          <h2 className="text-base font-semibold text-fg">Erase a person&apos;s data</h2>
          <p className="mt-1 text-sm text-fg-muted">
            For someone who asked you to delete their data. Deletes the account and personal data, keeps their comments signed “Former member”, and keeps
            invoices and payments for tax law. Not possible for the only admin, or while the account owns posts. People can also do this themselves from
            Account settings (confirmed by email).
          </p>
          <div className="mt-4">
            <EraseForPerson fresh={isFreshSession(me, FRESH_SESSION_SECONDS)} />
          </div>
        </Card>
      </div>
      {/* The person leads each row, so on a phone (where every row is a card, D-337) the card is named by whose data it is. */}
      <h2 className="mb-3 text-base font-semibold text-fg">Requests</h2>
      <Table
        head={
          <tr>
            <th className={th}>Person</th>
            <th className={th}>Type</th>
            <th className={th}>Requested</th>
            <th className={th}>Requested by</th>
            <th className={th}>Status</th>
            <th className={th}>Completed</th>
            <th className={th}>Details</th>
          </tr>
        }
      >
        {requests.length === 0 && (
          <tr>
            <td className={td} colSpan={7}>
              No exports or erasures yet.
            </td>
          </tr>
        )}
        {requests.map((r) => (
          <tr key={r.id}>
            <td className={`${td} min-w-48 [overflow-wrap:anywhere]`}>{r.person}</td>
            <td className={td}>{r.kind === "export" ? "Export" : "Erasure"}</td>
            <td className={`${td} whitespace-nowrap`}>{formatDateTime(r.createdAt.toISOString())}</td>
            <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{r.requestedBy}</td>
            <td className={td}>
              <StatusPill status={r.status} />
            </td>
            <td className={`${td} whitespace-nowrap`}>{r.completedAt ? formatDateTime(r.completedAt.toISOString()) : "—"}</td>
            <td className={td}>
              {r.summary}
              {r.backAfterRestore && <span className="block text-warning">The account exists again: erase it again.</span>}
            </td>
          </tr>
        ))}
      </Table>
      <p className="mt-4 text-sm text-fg-subtle">
        What each part of the database holds about a person, and what an export and an erasure do with it, is in the user manual (
        <Link href="/admin/user-manual/privacy" className="link">
          Personal data: export and deletion
        </Link>
        ). Records kept on erasure: {kept.map((t) => <code key={t} className="mx-0.5">{t}</code>)}. Every export and erasure is also in the{" "}
        <Link href="/admin/audit?q=privacy." className="link">
          audit log
        </Link>
        .
      </p>
    </>
  );
}
