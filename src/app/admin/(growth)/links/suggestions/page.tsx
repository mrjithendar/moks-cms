import Link from "@/components/admin/AdminLink";
import { AdminHeader } from "@/components/admin/ui";
import { Badge } from "@/components/seo/badges";
import { LinkDecision } from "@/components/seo/LinkDecision";
import { Empty, Section } from "@/components/seo/ui";
import { getDb } from "@/db";
import { linkReport } from "@/lib/seo-intel/internal-links";
import { getSeoSettings } from "@/lib/seo-intel/settings";

export const metadata = { title: "Link suggestions" };

/** Internal links → Link suggestions (D-318): the link changes waiting in open drafts, orphans and over-linked articles. */
export default async function LinkSuggestionsPage() {
  const s = await getSeoSettings();
  const r = await linkReport(await getDb(), s);
  const L = s.links;
  return (
    <>
      <AdminHeader title="Link suggestions" description="Internal links proposed in open drafts, and the articles that need links most (orphans) or have too many (over-linked)." />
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

      <Section title={`Orphans (${r.orphans.length})`} description="No other published article links to these. They get priority as link targets, within the limits shown on Internal links.">
        {r.orphans.length ? <ul className="flex flex-wrap gap-2">{r.orphans.map((o) => <li key={o.path}><Link href={`/admin/posts/${o.id}/insights`} className="inline-flex min-h-9 items-center rounded-full border border-line px-3 text-sm hover:bg-surface-muted">{o.title}</Link></li>)}</ul> : <Empty>No orphans.</Empty>}
      </Section>

      {r.overLinked.length > 0 && (
        <Section title={`Over-linked (${r.overLinked.length})`} description={`More internal links than 1 per ${L.wordsPerLink} words. No new links are proposed for these.`}>
          <ul className="flex flex-wrap gap-2">{r.overLinked.map((o) => <li key={o.path}><Badge t="amber">{o.title} · {o.outbound}/{o.cap}</Badge></li>)}</ul>
        </Section>
      )}
    </>
  );
}
