import Link from "next/link";
import { getDb } from "@/db";
import { AdminHeader, Card, Table, td, th } from "@/components/admin/ui";
import { SeoWorkspace } from "@/components/editorial/SeoWorkspace";
import { Badge } from "@/components/seo/badges";
import { ApiButton } from "@/components/seo/ApiButton";
import { BrokenLinks } from "@/components/seo/BrokenLinks";
import { KeywordLinks } from "@/components/seo/KeywordLinks";
import { LinkDecision } from "@/components/seo/LinkDecision";
import { LocalTime } from "@/components/LocalTime";
import { Empty, Section } from "@/components/seo/ui";
import { linkSuggestions } from "@/lib/seo-intel/content";
import { linkProblems } from "@/lib/seo-intel/broken-links";
import { cornerstoneFirst, linkReport } from "@/lib/seo-intel/internal-links";
import { listKeywords } from "@/lib/seo-intel/link-keywords";
import { getSeoSettings } from "@/lib/seo-intel/settings";

export const metadata = { title: "Internal linking" };

export default async function LinksPage({ searchParams }: { searchParams: Promise<{ sort?: string }> }) {
  const sort = (await searchParams).sort ?? "inbound";
  const s = await getSeoSettings();
  const db = await getDb();
  const [r, v1, keywords, problems] = await Promise.all([linkReport(db, s), linkSuggestions(), listKeywords(db), linkProblems(db)]);
  // Cornerstone articles (D-127) first, then the chosen order.
  const rows = [...r.rows].sort((a, b) => cornerstoneFirst(a, b) || (sort === "outbound" ? b.outbound - a.outbound : sort === "words" ? b.words - a.words : a.inbound - b.inbound));
  const L = s.links;
  return (
    <>
      <AdminHeader
        title="Internal linking"
        description={`A weekly job adds and publishes links on its own (${s.links.auto.enabled ? `on: up to ${s.links.auto.maxArticlesPerRun} articles a week, ≤ ${s.links.auto.maxExternalPerArticle} nofollow docs links each` : "off"}); other link changes are reviewed in drafts. Limits: ≤ ${L.maxNewPerDraft} new links per draft, total ≤ 1 per ${L.wordsPerLink} words, ≥ ${L.minWordsBetween} words apart, ≤ ${L.maxInboundPerTargetPerRun} new inbound per target per week, relevance ≥ ${L.minRelevance}. Never in headings, code, captions, the first sentence or existing links. Tune them in Settings (docs/seo/INTERNAL_LINKING.md).`}
      />
      <SeoWorkspace current="links">
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        {[["Published articles", r.rows.length], ["Orphans (no inbound)", r.orphans.length], ["Over the density cap", r.overLinked.length], ["Pending link changes", r.pending.filter((p) => p.change.decision === "pending").length]].map(([label, n]) => (
          <Card key={String(label)} className="!p-4"><p className="text-sm text-fg-subtle">{label}</p><p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{n}</p></Card>
        ))}
      </div>

      <Section title={`Broken links (${problems.broken.length})`} description={problems.lastRun ? undefined : "Not checked yet. The check runs weekly; run it now to start."}>
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm text-fg-muted">
          {problems.lastRun && <span>Last checked <LocalTime iso={problems.lastRun} /> · {Object.entries(problems.totals).map(([k, n]) => `${n} ${k}`).join(" · ")}</span>}
          <ApiButton url="/api/admin/seo/broken-links/check" label="Check links now" />
        </div>
        {problems.broken.length ? <BrokenLinks problems={problems.broken} /> : <Empty>No broken links found.</Empty>}
        {problems.redirected.length > 0 && (
          <details className="mt-4"><summary className="cursor-pointer text-sm text-fg-muted">Moved links ({problems.redirected.length}): they work through a redirect; point them at the new URL</summary>
            <div className="mt-3"><BrokenLinks problems={problems.redirected} moved /></div>
          </details>
        )}
      </Section>

      <Section title={`Keyword links (${keywords.length})`} description="Your keyword → URL list. The first mention of a keyword in an article links to its URL, in the weekly run and in the editor's link suggestions, within every limit on this page. External URLs are nofollow.">
        <KeywordLinks initial={keywords} />
      </Section>

      <Section title="Pending link suggestions" description="From open drafts. Accepting here is the same as accepting in the draft's review page; the article is published only when you approve its draft.">
        {r.pending.length ? (
          <ul className="grid gap-3">
            {r.pending.map((p) => (
              <li key={`${p.draft_id}-${p.change.id}`} className="rounded-xl border border-line bg-surface p-4">
                <p className="text-sm text-fg"><Link className="font-semibold underline" href={`/admin/review/${p.draft_id}`}>{p.title}</Link> → <code className="text-xs">{p.change.target}</code></p>
                <p className="mt-1 text-sm text-fg-muted">Anchor: “<span className="font-medium text-fg">{p.change.before}</span>”{p.change.location.headingPath ? ` in “${p.change.location.headingPath}”` : ""}</p>
                <p className="mt-1 text-xs text-fg-subtle">{p.change.rationale}</p>
                <div className="mt-2"><LinkDecision draftId={p.draft_id} changeId={p.change.id} decision={p.change.decision} /></div>
              </li>
            ))}
          </ul>
        ) : <Empty>No pending link changes. They are added to drafts by the weekly run.</Empty>}
      </Section>

      <Section title={`Orphans (${r.orphans.length})`} description="No other published article links to these. They get priority as link targets, within the limits above.">
        {r.orphans.length ? <ul className="flex flex-wrap gap-2">{r.orphans.map((o) => <li key={o.path}><Link href={`/admin/posts/${o.id}/insights`} className="inline-flex min-h-9 items-center rounded-full border border-line px-3 text-sm hover:bg-surface-muted">{o.title}</Link></li>)}</ul> : <Empty>No orphans.</Empty>}
      </Section>

      {r.overLinked.length > 0 && (
        <Section title={`Over-linked (${r.overLinked.length})`} description={`More internal links than 1 per ${L.wordsPerLink} words. No new links are proposed for these.`}>
          <ul className="flex flex-wrap gap-2">{r.overLinked.map((o) => <li key={o.path}><Badge t="amber">{o.title} · {o.outbound}/{o.cap}</Badge></li>)}</ul>
        </Section>
      )}

      <Section title="Link graph" description={`Cornerstone articles first. Inbound = published articles linking here; outbound = internal links in the body; cap = 1 per configured words. Cornerstone priority bonus as a link target: ${L.cornerstoneBonus ? `+${L.cornerstoneBonus}` : "none (empty in Settings)"}.`}>
        <nav aria-label="Sort" className="mb-2 flex gap-3 text-sm">{[["inbound", "Fewest inbound"], ["outbound", "Most outbound"], ["words", "Longest"]].map(([k, l]) => <Link key={k} href={`?sort=${k}`} aria-current={sort === k ? "true" : undefined} className={sort === k ? "font-semibold text-fg underline" : "text-fg-muted hover:underline"}>{l}</Link>)}</nav>
        {rows.length ? (
          <Table head={<tr><th className={th}>Article</th><th className={th}>Inbound</th><th className={th}>Outbound</th><th className={th}>Words</th><th className={th}>Cap</th></tr>}>
            {rows.map((row) => (
              <tr key={row.path}>
                <td className={`${td} min-w-56 [overflow-wrap:anywhere]`}><Link className="underline" href={`/admin/posts/${row.id}/insights`}>{row.title}</Link>{row.cornerstone && <> <Badge t="violet">cornerstone</Badge></>}<span className="block text-xs text-fg-subtle">{row.path}</span></td>
                <td className={`${td} tabular-nums`}>{row.inbound === 0 ? <Badge t="amber">0 · orphan</Badge> : row.inbound}</td>
                <td className={`${td} tabular-nums`}>{row.overLinked ? <Badge t="red">{row.outbound} · over cap</Badge> : row.outbound}</td>
                <td className={`${td} tabular-nums`}>{row.words.toLocaleString("en")}</td>
                <td className={`${td} tabular-nums`}>{row.cap}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty>No published articles in the database yet.</Empty>}
      </Section>

      {v1.length > 0 && (
        <details className="mb-8 text-sm"><summary className="cursor-pointer text-fg-muted">Related-article candidates from the recommendation rules ({v1.length})</summary>
          <ul className="mt-2 space-y-1 text-fg-muted">{v1.slice(0, 50).map((x) => <li key={x.id}>{x.sourceTitle} → {x.targetTitle} ({x.reason}, {x.score.toFixed(2)})</li>)}</ul>
        </details>
      )}
      </SeoWorkspace>
    </>
  );
}
