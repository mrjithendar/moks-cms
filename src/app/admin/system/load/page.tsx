import Link from "@/components/admin/AdminLink";
import { AdminHeader, Card, Table, td, th } from "@/components/admin/ui";
import { requestLoad } from "@/lib/request-stats";
import { requireRole } from "@/lib/session";

export const metadata = { title: "Request load" };
export const dynamic = "force-dynamic";

const WINDOWS = [5, 15, 60] as const;
const ms = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
const one = (v: number) => (Math.round(v * 10) / 10).toLocaleString("en-GB");
const KIND: Record<string, string> = { page: "Page load", navigation: "Click or preload", other: "Form or API" };

/**
 * Admin → System → Request load (2026-12-15): what every request of the last minutes cost the web pod that answers
 * this page. Heaviest routes first, by total server time. Each pod keeps its own numbers; reload to see another pod.
 */
export default async function RequestLoadPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  await requireRole("admin");
  const m = Number((await searchParams).m);
  const minutes = (WINDOWS as readonly number[]).includes(m) ? m : 15;
  const load = requestLoad(minutes);
  const perMin = load.requests / minutes;
  const busyPct = (load.busyMs / (minutes * 60_000)) * 100;
  const last = load.minuteSamples.at(-1);
  const worst = load.minuteSamples.reduce((x, s) => Math.max(x, s.loopP99Ms), 0);
  return (
    <>
      <AdminHeader
        title="Request load"
        description={`What each request of the last ${minutes} minutes cost the server pod ${load.pod}: server time, database queries and calls to other services. Each web pod keeps its own numbers.`}
        actions={
          <span className="flex flex-wrap gap-2 text-sm">
            {WINDOWS.map((w) => (
              <Link key={w} href={`/admin/system/load?m=${w}`} aria-current={w === minutes ? "page" : undefined} className={`rounded-full border px-3 py-1 ${w === minutes ? "border-accent text-fg" : "border-line text-fg-muted hover:text-fg"}`}>
                {w} min
              </Link>
            ))}
            <Link href="/admin/system" className="rounded-full border border-line px-3 py-1 text-fg-muted hover:text-fg">System status</Link>
          </span>
        }
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Card data-stat="" className="!p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">Requests</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{load.requests.toLocaleString("en-GB")}</p>
          <p className="text-xs text-fg-muted">{one(perMin)} a minute</p>
        </Card>
        <Card data-stat="" className="!p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">Database queries</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{load.queries.toLocaleString("en-GB")}</p>
          <p className="text-xs text-fg-muted">{one(load.requests ? load.queries / load.requests : 0)} per request</p>
        </Card>
        <Card data-stat="" className="!p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">Server time spent</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{ms(load.busyMs)}</p>
          <p className="text-xs text-fg-muted">{one(busyPct)}% of the window, requests overlapping</p>
        </Card>
        <Card data-stat="" className="!p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">CPU and waiting now</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{last ? `${Math.round(last.cpuPct)}%` : "—"}</p>
          <p className="text-xs text-fg-muted">{last ? `event loop delay ${ms(last.loopP99Ms)} (p99), worst ${ms(worst)}; ${Math.round(last.rssMb)} MB` : "first sample after a minute"}</p>
        </Card>
      </div>
      {load.shortWindow && <p className="mb-3 text-sm text-fg-muted">This pod started recording at {new Date(load.oldest).toISOString().slice(11, 16)} UTC, so the window is shorter.</p>}
      {load.routes.length ? (
        // D-335: on a phone each route is a card, its route across the top and its figures three to a line.
        <Table
          stack="grid"
          head={
            <tr>
              <th className={th}>Route</th>
              <th className={th}>Kind</th>
              <th className={`${th} text-right`}>Requests</th>
              <th className={`${th} text-right`}>Total time</th>
              <th className={`${th} text-right`}>Average</th>
              <th className={`${th} text-right`}>p95</th>
              <th className={`${th} text-right`}>Slowest</th>
              <th className={`${th} text-right`} title="Database queries per request: average (most)">Queries</th>
              <th className={`${th} text-right`} title="Average time per request spent waiting on other services">Other services</th>
            </tr>
          }
        >
          {load.routes.slice(0, 40).map((r) => (
            <tr key={`${r.route}-${r.kind}`}>
              <td className={`${td} sm:min-w-48 font-mono text-xs [overflow-wrap:anywhere]`}>{r.route}</td>
              <td className={`${td} text-sm`}>{KIND[r.kind]}</td>
              <td className={`${td} text-right tabular-nums`}>{r.count.toLocaleString("en-GB")}</td>
              <td className={`${td} text-right tabular-nums`}>{ms(r.totalMs)}</td>
              <td className={`${td} text-right tabular-nums`}>{ms(r.avgMs)}</td>
              <td className={`${td} text-right tabular-nums`}>{ms(r.p95Ms)}</td>
              <td className={`${td} text-right tabular-nums`}>{ms(r.maxMs)}</td>
              <td className={`${td} text-right tabular-nums`}>{one(r.avgQueries)} ({r.maxQueries})</td>
              <td className={`${td} text-right tabular-nums`}>{r.avgOutboundMs ? ms(r.avgOutboundMs) : "—"}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <Card>No request recorded on this pod in the last {minutes} minutes.</Card>
      )}
      {load.minuteSamples.length > 0 && (
        <Card className="mt-6">
          <h2 className="mb-2 font-semibold text-fg">This pod, minute by minute</h2>
          <Table stack="grid" head={<tr><th className={th}>Minute (UTC)</th><th className={`${th} text-right`}>CPU</th><th className={`${th} text-right`}>Event loop delay p99</th><th className={`${th} text-right`}>Worst delay</th><th className={`${th} text-right`}>Memory</th></tr>}>
            {[...load.minuteSamples].reverse().map((s) => (
              <tr key={s.at}>
                <td className={`${td} font-mono text-xs`}>{new Date(s.at).toISOString().slice(11, 16)}</td>
                <td className={`${td} text-right tabular-nums`}>{Math.round(s.cpuPct)}%</td>
                <td className={`${td} text-right tabular-nums`}>{ms(s.loopP99Ms)}</td>
                <td className={`${td} text-right tabular-nums`}>{ms(s.loopMaxMs)}</td>
                <td className={`${td} text-right tabular-nums`}>{Math.round(s.rssMb)} MB</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </>
  );
}
