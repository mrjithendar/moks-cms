import Link from "next/link";
import { Flash } from "@/components/admin/Flash";
import { AdminHeader, Card, Stat } from "@/components/admin/ui";
import { PageViewPicker } from "@/components/admin/PageViewPicker";
import { ragStatus } from "@/lib/rag/sync";
import { AgentError, articleIndexOverview } from "@/lib/seo-agent/client";
import { settingsHref } from "@/lib/settings-areas";
import { requireRole } from "@/lib/session";

export const metadata = { title: "Article index" };
export const dynamic = "force-dynamic";

/**
 * The article index (D-119): the shared Hybrid RAG service's collection of this site's published posts, which Ask the
 * Blog and the SEO agents search. This site writes it (lib/rag/sync.ts); the SEO agent reads it (seo-agent
 * app/rag_index.py) and reports here whether it can and how many posts it holds. Until D-119 this page browsed the
 * agent's own pgvector table, which is no longer written or searched.
 */

const linkCls = "font-semibold text-accent-text hover:underline";
const when = (s: string | null | undefined) => (s ? `${new Date(s).toISOString().slice(0, 16).replace("T", " ")} UTC` : "—");

export default async function ArticleIndexPage() {
  await requireRole("admin");
  const header = (
    <>
      <AdminHeader
        title="Article index"
        description="The published posts Ask the Blog and the SEO agents search: one collection in the shared Hybrid RAG service."
      />
      <PageViewPicker group="ai-settings" current="article-index" />
    </>
  );
  const [overview, sync] = await Promise.all([
    articleIndexOverview().then(
      (data) => ({ data, error: null as string | null }),
      (e: unknown) => ({ data: null, error: e instanceof AgentError ? e.message : "The SEO agent did not answer." }),
    ),
    ragStatus(),
  ]);
  const ov = overview.data;
  const jobs = sync.jobs;
  const rag = settingsHref("rag");
  return (
    <>
      {header}
      {!ov && <Flash error={overview.error ?? "The SEO agent did not answer."} />}
      {ov && !ov.available && (
        <Card className="mb-6 border-amber-500/40">
          <p className="font-semibold">The SEO agent cannot search the article index</p>
          <p className="mt-1 text-sm text-fg-subtle">
            {ov.reason || "It has no connection to the Hybrid RAG service."} Until its deployment has both, Ask the Blog answers with its fallback and the agents skip related articles.
          </p>
        </Card>
      )}
      {ov?.available && ov.error && (
        <Card className="mb-6 border-amber-500/40">
          <p className="font-semibold">The Hybrid RAG service did not answer the SEO agent</p>
          <p className="mt-1 break-words text-sm text-fg-subtle">{ov.error}</p>
        </Card>
      )}
      {!sync.config && (
        <Card className="mb-6 border-amber-500/40">
          <p className="font-semibold">This site is not sending posts to the article index</p>
          <p className="mt-1 text-sm text-fg-subtle">
            No bearer token is set under <Link className={linkCls} href={settingsHref("rag-connection")}>Settings → Integrations → MOKS RAG</Link>, so publishing a post does not index it.
          </p>
        </Card>
      )}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Posts indexed" value={ov?.documents === null || ov?.documents === undefined ? "—" : ov.documents.toLocaleString()} hint={ov?.collection ? <>Collection <span className="font-mono">{ov.collection}</span></> : undefined} />
        <Stat label="Synced in the last 7 days" value={(jobs.done ?? 0).toLocaleString()} hint={`Last sync ${when(sync.lastDoneAt)}`} />
        <Stat label="Waiting or retrying" value={((jobs.queued ?? 0) + (jobs.running ?? 0)).toLocaleString()} hint="Background sync jobs" />
        <Stat label="Failed in the last 7 days" value={(jobs.failed ?? 0).toLocaleString()} hint={sync.lastFailure ? `Last failure ${when(sync.lastFailure.at)}` : "None"} />
      </div>
      {sync.lastFailure && (
        <Card className="mb-6">
          <p className="font-semibold">Last failed sync</p>
          <p className="mt-1 break-words text-sm text-fg-subtle">{sync.lastFailure.error || "No error was recorded."}</p>
        </Card>
      )}
      <Card>
        <p className="font-semibold">Where things are</p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-fg-subtle">
          <li>
            Search the index and send every post again: <Link className={linkCls} href={rag}>Settings → AI & SEO → Hybrid RAG</Link> (Test search, Reindex all posts).
          </li>
          <li>
            A post is indexed when it is published or updated, and removed when it is unpublished, trashed or set to noindex. Members-only posts contribute only their free preview.
          </li>
          <li>
            The index is stored and embedded by the Hybrid RAG service{ov?.url ? <> at <span className="break-all font-mono">{ov.url}</span></> : null}. Its chunks and vectors are browsed in that service&apos;s own Qdrant dashboard, not here.
          </li>
        </ul>
      </Card>
    </>
  );
}
