import Link from "@/components/admin/AdminLink";
import { getDb } from "@/db";
import { StatStrip } from "@/components/admin/StatStrip";
import { AdminHeader, Table, td, th } from "@/components/admin/ui";
import { Button } from "@/components/ui/form";
import { Badge } from "@/components/seo/badges";
import { Empty, Section } from "@/components/seo/ui";
import { linkSuggestions } from "@/lib/seo-intel/content";
import { cornerstoneFirst, linkReport } from "@/lib/seo-intel/internal-links";
import { getSeoSettings } from "@/lib/seo-intel/settings";

export const metadata = { title: "Internal linking" };

/**
 * SEO intelligence → Internal links: the link counts, the link graph and the related-article candidates. Its other
 * parts are sub-pages of their own (D-318): Broken links, Keyword links and Link suggestions (pending suggestions,
 * orphans, over-linked).
 */
export default async function LinksPage({ searchParams }: { searchParams: Promise<{ sort?: string }> }) {
  const sort = (await searchParams).sort ?? "inbound";
  const s = await getSeoSettings();
  const db = await getDb();
  const [r, v1] = await Promise.all([linkReport(db, s), linkSuggestions()]);
  // Cornerstone articles (D-127) first, then the chosen order.
  const rows = [...r.rows].sort((a, b) => cornerstoneFirst(a, b) || (sort === "outbound" ? b.outbound - a.outbound : sort === "words" ? b.words - a.words : a.inbound - b.inbound));
  const L = s.links;
  return (
    <>
      <AdminHeader
        title="Internal linking"
        description={`How the site's articles link to each other, and the link changes waiting for review. Automatic weekly linking is ${s.links.auto.enabled ? "on" : "off"}.`}
        about={
          <>
            <p>{`A weekly job adds and publishes links on its own (${s.links.auto.enabled ? `on: up to ${s.links.auto.maxArticlesPerRun} articles a week, ≤ ${s.links.auto.maxExternalPerArticle} nofollow docs links each` : "off"}); other link changes are reviewed in drafts.`}</p>
            <p>{`Limits: ≤ ${L.maxNewPerDraft} new links per draft, total ≤ 1 per ${L.wordsPerLink} words, ≥ ${L.minWordsBetween} words apart, ≤ ${L.maxInboundPerTargetPerRun} new inbound per target per week, relevance ≥ ${L.minRelevance}. Never in headings, code, captions, the first sentence or existing links. Tune them in Settings (docs/seo/INTERNAL_LINKING.md).`}</p>
          </>
        }
      />
      <StatStrip
        label="Internal link figures"
        items={[
          { label: "Published articles", value: r.rows.length },
          { label: "Orphans (no inbound)", value: r.orphans.length },
          { label: "Over the density cap", value: r.overLinked.length },
          { label: "Pending link changes", value: r.pending.filter((p) => p.change.decision === "pending").length },
        ]}
      />

      <Section title="Link graph" description={`Cornerstone articles first. Inbound = published articles linking here; outbound = internal links in the body; cap = 1 per configured words. Cornerstone priority bonus as a link target: ${L.cornerstoneBonus ? `+${L.cornerstoneBonus}` : "none (empty in Settings)"}.`}>
        {/* Sort as one drop-down (UI plan phase 5, D-336); a GET form, so it works without script. */}
        <form method="get" className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor="links-sort" className="font-medium text-fg-muted">Sort</label>
          <select id="links-sort" name="sort" defaultValue={sort} className="min-h-10 rounded-lg border border-line-strong bg-surface px-3 text-fg">
            {[["inbound", "Fewest inbound"], ["outbound", "Most outbound"], ["words", "Longest"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <Button type="submit" variant="secondary" size="sm">Sort</Button>
        </form>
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
    </>
  );
}
