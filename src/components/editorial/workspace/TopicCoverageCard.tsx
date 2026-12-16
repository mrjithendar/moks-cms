import Link from "@/components/admin/AdminLink";
import { Card, PILL_TONES, Table, td, th, type PillTone } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { Empty } from "@/components/seo/ui";
import { buttonClass } from "@/components/ui/form";
import { calendarSectionHref, COVERAGE_PAGE_KEY } from "@/lib/editorial/calendar-address-keys";
import { COVERAGE_ACTION_LABEL, COVERED_POSITION, MIN_QUERIES, type CoveragePage, type CoverageRow } from "@/lib/seo-intel/topic-coverage";

/** Rows per page of the coverage table. */
export const COVERAGE_PAGE_SIZE = 10;

const n = (v: number) => v.toLocaleString("en-GB", { maximumFractionDigits: 0 });
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const TONE: Record<CoverageRow["action"], PillTone> = { plan_article: "warning", plan_supporting: "info", planned: "quiet", covered: "success" };

/** The topic a suggested article would target: the cluster's biggest query not yet on page one. */
const topicOf = (r: CoverageRow) => r.uncovered[0] ?? r.parentTopic;

/**
 * Editorial → Calendar → Results → Topic coverage (Phase 14, D-359): each query cluster's share of Search Console
 * impressions on page one, the pages serving it, any Calendar item already planned for it, and the suggested action.
 * "Add topic" sends the cluster's biggest uncovered query to the Calendar as a topic by hand, which is validated like
 * any other; nothing else changes until someone acts. `keep` is the Calendar's other query keys.
 */
export function TopicCoverageCard({ data, page, keep, pageSize = COVERAGE_PAGE_SIZE }: { data: CoveragePage; page: number; keep: Record<string, string>; pageSize?: number }) {
  const pages = Math.max(1, Math.ceil(data.total / pageSize));
  const others = Object.fromEntries(Object.entries(keep).filter(([k]) => k !== COVERAGE_PAGE_KEY));
  const href = (p: number) => calendarSectionHref("results", others, { [COVERAGE_PAGE_KEY]: p > 1 ? String(p) : null });
  return (
    <Card>
      <h3 id="coverage-h" className="text-base font-semibold text-fg">
        Topic coverage <span className="text-sm font-normal text-fg-muted">({data.total === 0 ? "no cluster with enough data" : `${n(data.total)} ${data.total === 1 ? "cluster" : "clusters"}`})</span>
      </h3>
      <p className="mt-1 text-sm text-fg-muted">
        How much of each Search Console query cluster&apos;s impressions reach a page in the top {COVERED_POSITION}
        {data.period ? `, ${dayLabel(data.period.start)} to ${dayLabel(data.period.end)}` : ""}. A cluster is shown only with at least {n(data.minImpressions)} impressions and {MIN_QUERIES} queries. The most impressions not yet on page one come first.
      </p>
      <div className="mt-3">
        {data.rows.length === 0 ? (
          <Empty>{data.asOf ? "No query cluster has enough impressions and queries yet. The keywords refresh groups Search Console queries into clusters." : "No Search Console data yet."}</Empty>
        ) : (
          <Table
            stack="grid"
            head={
              <tr>
                <th className={th}>Topic</th>
                <th className={th}>On page one</th>
                <th className={th}>Pages</th>
                <th className={th}>Suggested action</th>
              </tr>
            }
          >
              {data.rows.map((r) => (
                <tr key={`${r.clusterId}-${r.parentTopic}`}>
                  <td className={`${td} sm:min-w-48 [overflow-wrap:anywhere]`}>
                    <span className="font-medium text-fg">{r.parentTopic}</span>
                    <span className="block text-xs text-fg-subtle">
                      {n(r.queries)} queries, {n(r.impressions)} impressions, {n(r.clicks)} clicks
                    </span>
                  </td>
                  <td className={td}>
                    {Math.round(r.coveredShare * 100)}%<span className="block text-xs text-fg-subtle">{n(r.coveredQueries)} of {n(r.queries)} queries</span>
                  </td>
                  <td className={td}>
                    {n(r.pages)}
                    <span className="block text-xs text-fg-subtle">{n(r.articles)} {r.articles === 1 ? "article" : "articles"}</span>
                  </td>
                  <td className={`${td} sm:min-w-48 [overflow-wrap:anywhere]`}>
                    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[TONE[r.action]]}`}>{COVERAGE_ACTION_LABEL[r.action]}</span>
                    <span className="mt-1 block text-xs text-fg-muted">{r.reason}</span>
                    {(r.action === "plan_article" || r.action === "plan_supporting") && (
                      <span className="mt-2 block">
                        <ApiButton
                          url="/api/admin/seo/calendar"
                          body={{ title: topicOf(r), primaryKeyword: topicOf(r), notes: `Topic coverage (${r.parentTopic}): ${r.reason}` }}
                          label="Add topic"
                          confirm={`Add "${topicOf(r)}" to the Calendar as a topic? It is validated first, like a topic added by hand.`}
                        />
                      </span>
                    )}
                  </td>
                </tr>
              ))}
          </Table>
        )}
      </div>
      {pages > 1 && (
        <nav aria-label="Topic coverage pages" className="mt-3 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          {page > 1 && <Link className={buttonClass("secondary", "sm")} href={href(page - 1)}>Previous</Link>}
          <span>
            Page {page} of {pages}
          </span>
          {page < pages && <Link className={buttonClass("secondary", "sm")} href={href(page + 1)}>Next</Link>}
        </nav>
      )}
    </Card>
  );
}
