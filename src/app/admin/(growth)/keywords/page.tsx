import { sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { AdminHeader, Card } from "@/components/admin/ui";
import { PageViewPicker } from "@/components/admin/PageViewPicker";
import { Badge } from "@/components/seo/badges";
import { KeywordFilters } from "@/components/seo/KeywordFilters";
import { KeywordTable } from "@/components/seo/KeywordTable";
import { Empty, Pager, Section } from "@/components/seo/ui";
import { cannibalization, clusterSummary, keywordTable, parseKwParams, sparklines } from "@/lib/seo-intel/keywords";
import { contentGapsAddress, KEYWORD_VIEWS } from "@/lib/seo-workspace";

export const metadata = { title: "Keywords" };

/** Each view's name and what it shows (lib/seo-workspace.ts); the views of Keywords are lib/page-views.ts (D-312). */
const VIEW = new Map(KEYWORD_VIEWS.map((v) => [v.id, v]));

export default async function KeywordsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  // Content gaps is a page of its own since D-318: its old address opens it, the filters kept.
  if (sp.view === "gaps") redirect(contentGapsAddress(sp));
  const p = parseKwParams(sp);
  const db = await getDb();
  const [table, clusters, views] = await Promise.all([
    p.view === "cannibalization" ? null : keywordTable(p),
    clusterSummary(db),
    rowsOf<{ name: string; params: Record<string, string> }>(await db.execute(sql`select name, params from seo_saved_views where page = 'keywords' order by name`)),
  ]);
  const cannibal = p.view === "cannibalization" ? await cannibalization(p) : [];
  const spark = table ? await sparklines(table.rows.map((r) => r.query), p.days === 90 ? 90 : 28) : new Map<string, number[]>();
  const base = new URLSearchParams(Object.entries(sp).filter(([, v]) => v) as [string, string][]);
  const siteBuckets = table?.curve ? table.curve.source.filter((x) => x === "site").length : 0;
  return (
    <>
      <AdminHeader
        title="Keyword opportunities"
        description="From your Search Console data; anonymised queries are not included, so totals are partial. Volume and keyword difficulty (KD) come from DataForSEO when it is configured (Settings → Integrations → DataForSEO) and show — otherwise."
      />
      <PageViewPicker group="keywords" current={p.view} filters={base} />
      <div className="mb-4 min-w-0">
        <h2 className="text-xl font-semibold tracking-tight text-fg">{VIEW.get(p.view)!.label}</h2>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">{VIEW.get(p.view)!.description}</p>
      </div>

      <KeywordFilters p={p} sp={sp} view={p.view} exportQuery={base} clusters={clusters} views={views} />

      {table && (
        <Section title={`${table.total.toLocaleString("en")} quer${table.total === 1 ? "y" : "ies"}`} description={table.period ? `${table.period.start} – ${table.period.end}, compared with ${table.period.prevStart} – ${table.period.prevEnd}. Expected CTR uses your site's curve for ${siteBuckets} of 30 positions (the rest use a conservative default).` : undefined}>
          {table.rows.length ? <Suspense><KeywordTable rows={table.rows.map((r) => ({ ...r, spark: spark.get(r.query) ?? [] }))} view={p.view} days={p.days} /></Suspense> : <Empty>{table.asOf ? "No queries match these filters." : "No Search Console data yet. Connect it under Integrations and run a sync."}</Empty>}
          <Pager total={table.total} limit={p.limit} offset={p.offset} base={base} />
        </Section>
      )}

      {p.view === "cannibalization" && (
        <Section title={`${cannibal.length} queries split across pages`}>
          {cannibal.length ? (
            <ul className="grid gap-3">
              {cannibal.map((c) => (
                <li key={c.query}>
                  <Card className="!p-4">
                    <div className="flex flex-wrap items-center gap-2"><p className="font-semibold text-fg">{c.query}</p><Badge t={c.fix.action === "consolidate" ? "amber" : "blue"}>Suggested: {c.fix.action}</Badge><span className="text-xs text-fg-subtle">{c.total.toLocaleString("en")} impressions · top page changed on {Math.round(c.volatility * 100)}% of days</span></div>
                    <ul className="mt-2 space-y-1.5">
                      {c.pages.map((pg) => (
                        <li key={pg.page} className="text-sm">
                          <div className="flex justify-between gap-3"><span className="truncate text-fg-muted">{pg.page.replace(/^https?:\/\/[^/]+/, "")}</span><span className="shrink-0 tabular-nums text-fg">{Math.round(pg.share * 100)}% · pos {pg.position?.toFixed(1) ?? "—"}</span></div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-sunken"><div className="h-full bg-accent" style={{ width: `${Math.round(pg.share * 100)}%` }} /></div>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-sm text-fg-muted">{c.fix.why}</p>
                  </Card>
                </li>
              ))}
            </ul>
          ) : <Empty>No query is split across several of your pages in this period.</Empty>}
        </Section>
      )}

    </>
  );
}
