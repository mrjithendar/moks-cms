import Link from "@/components/admin/AdminLink";
import { AdminHeader, Card, Stat, StatusPill } from "@/components/admin/ui";
import { buttonClass } from "@/components/ui/form";
import { CHECK_GROUPS, systemChecks, type Check } from "@/lib/health";
import { requireRole } from "@/lib/session";

export const metadata = { title: "System status" };
export const dynamic = "force-dynamic";

const ORDER: Record<Check["status"], number> = { down: 0, degraded: 1, "not configured": 2, ok: 3 };

/** Where a check is configured: its admin page in a new tab, or the deployment setting that holds it. */
function Configure({ c }: { c: Check }) {
  if (c.href)
    return (
      <a href={c.href} target="_blank" rel="noopener" className="link whitespace-nowrap" aria-label={`Configure ${c.name} (opens in a new tab)`}>
        Configure ↗
      </a>
    );
  if (c.env) return <span className="text-xs text-fg-subtle">Deployment: <code>{c.env}</code></span>;
  return <span className="text-xs text-fg-subtle">Nothing to configure</span>;
}

export default async function SystemPage() {
  await requireRole("admin");
  const { app, checks } = await systemChecks();
  const count = (s: Check["status"]) => checks.filter((c) => c.status === s).length;
  const problems = count("down") + count("degraded");
  return (
    <>
      <AdminHeader
        title="System status"
        description={problems ? `${problems} check(s) need attention. Each row links to the page where it is configured.` : "Live checks of every service the site depends on. Each row links to the page where it is configured."}
        actions={
          <>
            <Link href="/admin/system" prefetch={false} className={buttonClass("primary")}>Re-run checks</Link>
            <Link href="/admin/system/load" className={buttonClass("secondary")}>Request load</Link>
          </>
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(["down", "degraded", "not configured", "ok"] as const).map((s) => (
          <Stat key={s} label={s === "ok" ? "Healthy" : s === "down" ? "Down" : s === "degraded" ? "Degraded" : "Not configured"} value={count(s)} />
        ))}
      </div>
      <Card className="mb-6">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          {Object.entries(app).map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs uppercase tracking-wider text-fg-subtle">{k}</dt>
              <dd className="mt-1 font-mono text-sm text-fg [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {/* One list of every check, by group (UI plan phase 5, D-337): a table per group drew a card per row on a phone
          with the column names repeated, and several tables one after another. Problems come first in each group. */}
      <ul aria-label="Checks" className="overflow-hidden rounded-xl border border-line bg-surface">
        {CHECK_GROUPS.map((g) => {
          const rows = checks.filter((c) => c.group === g).sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name));
          if (!rows.length) return null;
          return (
            <li key={g} className="border-t border-line first:border-t-0">
              <h2 id={`g-${g}`} className="bg-surface-muted px-4 py-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{g}</h2>
              <ul aria-labelledby={`g-${g}`} className="divide-y divide-line">
                {rows.map((c) => (
                  <li key={c.name} className="px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <span className="font-medium text-fg">{c.name}</span>
                      <span className="flex items-center gap-2">
                        {c.ms !== null && <span className="font-mono text-xs text-fg-muted">{c.ms} ms</span>}
                        <StatusPill status={c.status} />
                      </span>
                    </div>
                    {c.detail && <p className="mt-1 text-sm text-fg-muted [overflow-wrap:anywhere]">{c.detail}</p>}
                    <p className="mt-1 text-sm"><Configure c={c} /></p>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </>
  );
}
