import Link from "@/components/admin/AdminLink";
import { Card, Stat, Table, td, th } from "@/components/admin/ui";
import { BarList, TrendLine } from "@/components/seo/Charts";
import { Empty, fmtInt, fmtPct, fmtPos, Section } from "@/components/seo/ui";
import { searchPerformance, visitorAnalytics, type Filters, type SourceStatus } from "@/lib/seo-intel/queries";

/** A source that has never delivered a row: its numbers are not measured yet, never 0 (no fake metrics). */
const notMeasured = (s: SourceStatus) => s.state === "disconnected" || s.state === "never_synced";

function NotMeasured({ what }: { what: string }) {
  return (
    <Empty>
      Not measured yet. {what} appears here after <Link className="underline" href="/admin/settings/integrations?section=search-console">Search Console &amp; GA4</Link> are connected and a <Link className="underline" href="/admin/sync">sync</Link> has run.
    </Empty>
  );
}

type PageMove = { page: string; title: string | null; articleId: string | null; clicks: number; prevClicks: number | null; delta: number; position: number | null };

function MovesTable({ rows, empty }: { rows: PageMove[]; empty: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <Table head={<tr><th className={th}>Page</th><th className={th}>Clicks</th><th className={th}>Δ clicks</th><th className={th}>Position</th></tr>}>
      {rows.map((r) => (
        <tr key={r.page}>
          <td className={`${td} max-w-xs min-w-48 [overflow-wrap:anywhere]`}>
            {r.articleId ? <Link className="underline" href={`/admin/posts/${r.articleId}/insights`}>{r.title ?? r.page}</Link> : r.page.replace(/^https?:\/\/[^/]+/, "") || r.page}
          </td>
          <td className={`${td} tabular-nums`}>{fmtInt(r.clicks)}</td>
          <td className={`${td} tabular-nums`}>{r.delta > 0 ? "+" : r.delta < 0 ? "−" : ""}{fmtInt(Math.abs(r.delta))}</td>
          <td className={`${td} tabular-nums`}>{fmtPos(r.position)}</td>
        </tr>
      ))}
    </Table>
  );
}

/**
 * Search & traffic's search detail (D-334): what was unique to the Search performance page, which folded into Search &
 * traffic. Clicks by device and by country, and the pages gaining and losing the most clicks against the previous
 * period (the Top movers card above shows only five). Top queries, striking distance and low CTR are Keywords views,
 * and every page with its clicks and position is Page insights, so they are linked, not repeated.
 */
export async function SearchDetail({ f }: { f: Filters }) {
  const d = await searchPerformance(f);
  const none = notMeasured(d.status);
  return (
    <>
      <Section id="search-clicks" title="Where search clicks come from" description={`Search Console, ${f.searchType} search, ${d.period.start} – ${d.period.end}.`}>
        {none ? <NotMeasured what="Clicks by device and country" /> : (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><h3 className="mb-3 text-sm font-semibold text-fg">By device</h3><BarList label="Search clicks by device" items={d.devices.map((x) => ({ key: x.key, value: x.clicks, hint: `${fmtInt(x.impressions)} impressions` }))} /></Card>
            <Card><h3 className="mb-3 text-sm font-semibold text-fg">By country</h3><BarList label="Search clicks by country" items={d.countries.map((x) => ({ key: x.key.toUpperCase(), value: x.clicks, hint: `${fmtInt(x.impressions)} impressions` }))} /><p className="mt-3 text-xs text-fg-muted">ISO 3166 alpha-3 codes, as Search Console reports them.</p></Card>
          </div>
        )}
      </Section>
      <Section id="page-moves" title="Pages gaining and losing clicks" description={`Against ${d.period.prevStart} – ${d.period.prevEnd}. Every page, sortable: Page insights.`}>
        {none ? <NotMeasured what="Page movement" /> : (
          <div className="grid gap-4 xl:grid-cols-2">
            <div><h3 className="mb-2 text-sm font-semibold text-fg">Gaining</h3><MovesTable rows={d.gaining} empty="No page gained clicks in this period." /></div>
            <div><h3 className="mb-2 text-sm font-semibold text-fg">Losing</h3><MovesTable rows={d.losing} empty="No page lost clicks in this period." /></div>
          </div>
        )}
        <p className="mt-3 text-sm text-fg-muted">
          More detail: <Link className="underline" href="/admin/page-insights">Page insights</Link> (every page with its clicks, position and GA4 sessions), <Link className="underline" href="/admin/keywords">Keywords</Link> (top queries), <Link className="underline" href="/admin/keywords?view=striking">Striking distance</Link> and <Link className="underline" href="/admin/keywords?view=low_ctr">Low CTR</Link>.
        </p>
      </Section>
    </>
  );
}

/**
 * Search & traffic → Visitors (D-334): GA4 visits on the site, from the same loader as Visitor analytics
 * (visitorAnalytics), for the same period. Sessions are visits measured on the site, never added to Search Console
 * clicks. Not measured yet until GA4 has synced; a dash for a figure GA4 did not report.
 */
export async function VisitorsSection({ f }: { f: Filters }) {
  const d = await visitorAnalytics(f);
  const none = notMeasured(d.status);
  const hasRows = d.trend.length > 0;
  const sessions = hasRows ? d.trend.reduce((s, t) => s + t.sessions, 0) : null;
  const organic = hasRows ? d.trend.reduce((s, t) => s + t.organic, 0) : null;
  const landing = d.landing.slice(0, 10);
  return (
    <Section id="visitors" title="Visitors" description={<>Google Analytics 4, {d.period.start} – {d.period.end}. {d.note} Filters and every landing page: <Link className="underline" href="/admin/analytics">Visitor analytics</Link>.</>}>
      {none ? <NotMeasured what="Visitor data" /> : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Stat label="Sessions (all channels)" value={fmtInt(sessions)} />
            <Stat label="Organic search sessions" value={fmtInt(organic)} hint={sessions ? `${fmtPct(organic! / sessions)} of sessions` : undefined} />
          </div>
          <Card><h3 className="mb-3 text-sm font-semibold text-fg">Sessions per day</h3><TrendLine label="Sessions" data={d.trend.map((t) => ({ date: t.date, value: t.sessions }))} /></Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><h3 className="mb-3 text-sm font-semibold text-fg">Channels</h3><BarList label="Sessions by channel" items={d.channels.map((x) => ({ key: x.key, value: x.sessions, hint: `engagement ${fmtPct(x.engagementRate)}` }))} /></Card>
            <Card><h3 className="mb-3 text-sm font-semibold text-fg">Devices</h3><BarList label="Sessions by device" items={d.devices.map((x) => ({ key: x.key, value: x.sessions }))} /></Card>
            <Card><h3 className="mb-3 text-sm font-semibold text-fg">Countries</h3><BarList label="Sessions by country" items={d.countries.map((x) => ({ key: x.key, value: x.sessions }))} /></Card>
            <Card><h3 className="mb-3 text-sm font-semibold text-fg">New vs returning</h3><BarList label="Sessions by new vs returning" items={d.newVsReturning.map((x) => ({ key: x.key, value: x.sessions }))} /></Card>
          </div>
          <div>
            <h3 className="mb-2 text-sm font-semibold text-fg">Top landing pages</h3>
            {landing.length ? (
              <Table head={<tr><th className={th}>Landing page</th><th className={th}>Sessions</th><th className={th}>Organic</th><th className={th}>Engagement rate</th></tr>}>
                {landing.map((r) => (
                  <tr key={r.page}>
                    <td className={`${td} max-w-xs min-w-48 [overflow-wrap:anywhere]`}>{r.articleId ? <Link className="underline" href={`/admin/posts/${r.articleId}/insights`}>{r.title ?? r.page}</Link> : r.page}</td>
                    <td className={`${td} tabular-nums`}>{fmtInt(r.sessions)}</td>
                    <td className={`${td} tabular-nums`}>{fmtInt(r.organic)}</td>
                    <td className={`${td} tabular-nums`}>{r.sessions ? fmtPct(r.engagementRate) : "—"}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty>No GA4 landing-page data for this period.</Empty>}
          </div>
        </div>
      )}
    </Section>
  );
}
