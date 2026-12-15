import { sql } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { AdminHeader, Card } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { Badge } from "@/components/seo/badges";
import { KeywordFilters } from "@/components/seo/KeywordFilters";
import { Empty, Section } from "@/components/seo/ui";
import { askState } from "@/lib/seo-agent/ask-settings";
import { askGapClusters } from "@/lib/seo-agent/gaps";
import { clusterSummary, contentGaps, parseKwParams } from "@/lib/seo-intel/keywords";
import { KEYWORD_VIEWS, keywordViewHref } from "@/lib/seo-workspace";

export const metadata = { title: "Content gaps" };

const GAPS = KEYWORD_VIEWS.find((v) => v.id === "gaps")!;

/**
 * Content opportunities → Content gaps (D-318): the keyword report's content gaps view as a page of its own, under
 * Content opportunities (it was /admin/keywords?view=gaps, which now redirects here). Query clusters with demand but no
 * page that ranks, and the questions Ask the Blog could not answer; the keyword filters narrow it as before.
 */
export default async function ContentGapsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  // A saved keyword view (Saved views) opened here: another view is the Keywords page's.
  if (sp.view && sp.view !== "gaps") {
    const q = new URLSearchParams(Object.entries(sp).filter(([, v]) => v) as [string, string][]);
    redirect(`/admin/keywords?${q}`);
  }
  const p = parseKwParams({ ...sp, view: "gaps" });
  const db = await getDb();
  const [gaps, asked, ask, clusters, views] = await Promise.all([
    contentGaps(p),
    askGapClusters().catch(() => []),
    askState().catch(() => null),
    clusterSummary(db),
    rowsOf<{ name: string; params: Record<string, string> }>(await db.execute(sql`select name, params from seo_saved_views where page = 'keywords' order by name`)),
  ]);
  const askOn = ask?.on ?? false;
  const base = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "view") as [string, string][]);
  const exportQuery = new URLSearchParams(base);
  exportQuery.set("view", "gaps");
  /** A cluster's queries: Keywords → All queries with the cluster filter, the other filters kept. */
  const clusterHref = (id: number) => {
    const q = new URLSearchParams(base);
    q.set("cluster", String(id));
    return keywordViewHref("all", q);
  };
  return (
    <>
      <AdminHeader title="Content gaps" description={`${GAPS.description} From your Search Console data, with the questions readers asked Ask the Blog that no article answered.`} />

      <KeywordFilters p={p} sp={sp} exportQuery={exportQuery} clusters={clusters} views={views} />

      <Section title={`${gaps.length} content gaps`} description="Clusters are built from query wording (no embedding store); run the daily refresh after a sync to update them.">
        {gaps.length ? (
          <ul className="grid gap-3 sm:grid-cols-2">
            {gaps.map((g) => (
              <li key={g.clusterId}><Card className="!p-4">
                <p className="text-xs text-fg-subtle">Parent topic</p>
                <p className="font-semibold text-fg">{g.parentTopic}</p>
                <p className="mt-1 text-sm tabular-nums text-fg-muted">{g.queries} queries · {g.impressions.toLocaleString("en")} impressions · best position {g.bestPosition?.toFixed(1) ?? "—"}</p>
                <p className="mt-2 text-xs text-fg-subtle">{g.topQueries.join(" · ")}</p>
                <Link className="mt-2 inline-block text-sm underline" href={clusterHref(g.clusterId)}>See its queries</Link>
              </Card></li>
            ))}
          </ul>
        ) : <Empty>No content gaps: every cluster with demand has a page ranking in the top 15.</Empty>}
      </Section>

      <Section title={`${asked.length} asked on site`} description="Questions readers asked Ask the Blog that no article answered, clustered weekly. Source: Ask the Blog (not Search Console); counts are questions, not impressions.">
        {asked.length ? (
          <ul className="grid gap-3 sm:grid-cols-2">
            {asked.map((g) => (
              <li key={g.clusterId}><Card className="!p-4">
                <div className="flex items-center justify-between gap-2">
                  <Badge t="violet" title="Source: Ask the Blog questions, not Search Console">Asked on site</Badge>
                  <span className="text-xs tabular-nums text-fg-subtle">asked {g.asked}× · last {g.lastSeen.slice(0, 10)}</span>
                </div>
                <p className="mt-2 font-semibold text-fg">{g.label}</p>
                <ul className="mt-1 space-y-0.5 text-sm text-fg-muted">
                  {g.questions.slice(0, 3).map((q) => <li key={q.id}>“{q.question}”{q.asked > 1 ? ` (${q.asked}×)` : ""}</li>)}
                </ul>
                <div className="mt-3 flex flex-wrap gap-2">
                  {g.status === "sent" ? (
                    <Link className="text-sm underline" href="/admin/calendar">On the editorial calendar</Link>
                  ) : (
                    <>
                      <ApiButton url={`/api/admin/seo/keywords/ask-gaps/${g.questions[0]!.id}`} body={{ action: "calendar" }} label="Send to editorial calendar" />
                      <ApiButton url={`/api/admin/seo/keywords/ask-gaps/${g.questions[0]!.id}`} body={{ action: "ignore" }} label="Ignore" variant="ghost" />
                    </>
                  )}
                </div>
              </Card></li>
            ))}
          </ul>
        ) : <Empty>No unanswered reader questions{" "}(Ask the Blog is {askOn ? "on" : "off"}).</Empty>}
      </Section>
    </>
  );
}
