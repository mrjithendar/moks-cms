import Link from "@/components/admin/AdminLink";
import { Flash, type FlashParams } from "@/components/admin/Flash";
import { AdminHeader, Card, Stat, Table, td, th } from "@/components/admin/ui";
import { Button } from "@/components/ui/form";
import { adminActor } from "@/lib/admin";
import { browseTable, connectionInfo, MAINTENANCE, runMaintenance, tableStats } from "@/lib/db-admin";
import { flash } from "@/lib/flash";
import { requireRole } from "@/lib/session";

export const metadata = { title: "Database" };
export const dynamic = "force-dynamic";

async function maintain(form: FormData) {
  "use server";
  const actor = await adminActor();
  await flash("/admin/database", () => runMaintenance(actor, String(form.get("task"))));
}

function cell(v: unknown): string {
  if (v === null || v === undefined) return "∅";
  const s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
}

/** The row browser's page buttons: 40px tall, so a thumb hits them (D-337). */
const PAGER = "inline-flex min-h-10 items-center rounded-lg border border-line-strong px-3 font-medium text-fg hover:bg-surface-muted";

export default async function DatabasePage({ searchParams }: { searchParams: FlashParams }) {
  await requireRole("admin");
  const sp = await searchParams;
  const [conn, tables] = await Promise.all([connectionInfo(), tableStats()]);
  const selected = sp.table && tables.some((t) => t.name === sp.table) ? sp.table : null;
  const browse = selected ? await browseTable(selected, Number(sp.page) || 1) : null;
  const totalBytes = tables.reduce((n, t) => n + t.bytes, 0);
  const pages = browse ? Math.max(1, Math.ceil(browse.total / browse.pageSize)) : 1;

  return (
    <>
      <AdminHeader
        title="Database"
        description="Connection, table sizes and maintenance. The browser is read-only; passwords, tokens and secret settings are always redacted."
      />
      <Flash ok={sp.ok} error={sp.error} />

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        <Stat label="Round trip" value={`${conn.latencyMs} ms`} />
        <Stat label="Tables" value={tables.length} />
        <Stat label="Rows (est.)" value={tables.reduce((n, t) => n + t.rows, 0).toLocaleString()} />
        <Stat label="Size" value={`${(totalBytes / 1024 / 1024).toFixed(1)} MB`} />
      </div>

      <Card className="mb-6">
        <h2 className="mb-1 text-lg font-semibold text-fg">Connection</h2>
        <p className="mb-4 font-mono text-xs text-fg-muted [overflow-wrap:anywhere]">{conn.target}</p>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {Object.entries(conn.details).map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs uppercase tracking-wider text-fg-muted">{k}</dt>
              <dd className="mt-1 text-sm text-fg [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-xs text-fg-muted">
          The connection string comes from the <code>DATABASE_URL</code> key of Secret <code>jithendar-com-env</code>. Change it there and redeploy; it cannot be changed from the browser, so a typo can never lock you out of the admin.
        </p>
      </Card>

      {browse ? (
        <Card className="mb-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-fg">
              <code>{browse.table}</code> <span className="text-sm font-normal text-fg-muted">· {browse.total.toLocaleString()} rows · page {browse.page} of {pages}</span>
            </h2>
            <nav aria-label="Pages of rows" className="flex flex-wrap gap-2 text-sm">
              {browse.page > 1 && <Link className={PAGER} href={`/admin/database?table=${browse.table}&page=${browse.page - 1}`}>← Previous</Link>}
              {browse.page < pages && <Link className={PAGER} href={`/admin/database?table=${browse.table}&page=${browse.page + 1}`}>Next →</Link>}
              <Link className={PAGER} href="/admin/database">Close</Link>
            </nav>
          </div>
          {/* On a phone each row is a card of column: value lines (UI plan phase 5, D-337), wrapping long values instead of
              a table of many narrow, cut-off columns scrolled sideways. The table from 640px. */}
          <ol className="space-y-3 sm:hidden">
            {browse.rows.map((r, i) => (
              <li key={i} className="rounded-lg border border-line p-3">
                <dl className="space-y-1.5 text-xs">
                  {browse.columns.map((c) => (
                    <div key={c} className="min-w-0">
                      <dt className="font-semibold text-fg-muted">{c}</dt>
                      <dd className="line-clamp-3 font-mono text-fg [overflow-wrap:anywhere]">{cell(r[c]) || "—"}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
            {browse.rows.length === 0 && <li className="py-6 text-sm text-fg-muted">No rows.</li>}
          </ol>
          <div className="hidden overflow-x-auto sm:block">
            <table className="min-w-full divide-y divide-line text-xs">
              <thead>
                <tr>{browse.columns.map((c) => <th key={c} className="whitespace-nowrap px-3 py-2 text-left font-semibold text-fg-muted">{c}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-line">
                {browse.rows.map((r, i) => (
                  <tr key={i}>
                    {browse.columns.map((c) => <td key={c} className="max-w-xs truncate whitespace-nowrap px-3 py-2 font-mono text-fg-muted" title={cell(r[c])}>{cell(r[c])}</td>)}
                  </tr>
                ))}
                {browse.rows.length === 0 && <tr><td className="px-3 py-6 text-fg-muted" colSpan={browse.columns.length}>No rows.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      <Table head={<tr><th className={th}>Table</th><th className={th}>Rows (est.)</th><th className={th}>Size</th><th className={th}>Last vacuum</th><th className={th}>Last analyze</th><th className={th}><span className="sr-only">Actions</span></th></tr>}>
        {tables.map((t) => (
          <tr key={t.name}>
            <td className={`${td} font-mono`}>{t.name}</td>
            <td className={td}>{t.rows.toLocaleString()}</td>
            <td className={`${td} whitespace-nowrap`}>{t.size}</td>
            <td className={`${td} text-xs`}>{t.lastVacuum?.slice(0, 16) ?? "—"}</td>
            <td className={`${td} text-xs`}>{t.lastAnalyze?.slice(0, 16) ?? "—"}</td>
            <td className={`${td} text-right`}><Link className="font-semibold text-accent-text hover:underline" href={`/admin/database?table=${t.name}`}>Browse</Link></td>
          </tr>
        ))}
      </Table>

      <Card className="mt-6">
        <h2 className="mb-1 text-lg font-semibold text-fg">Maintenance</h2>
        <p className="mb-4 text-sm text-fg-muted">Safe housekeeping. Each run is recorded in the audit log. Postgres also autovacuums on its own.</p>
        <div className="flex flex-wrap gap-3">
          {Object.entries(MAINTENANCE).map(([task, label]) => (
            <form key={task} action={maintain} className="max-w-full">
              <input type="hidden" name="task" value={task} />
              <Button type="submit" variant="secondary">{label}</Button>
            </form>
          ))}
        </div>
      </Card>
    </>
  );
}
