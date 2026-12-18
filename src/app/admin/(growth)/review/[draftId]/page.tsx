import { sql } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { AgentRunStatus } from "@/components/seo/AgentRunStatus";
import { DiffReview, type SubmissionRow } from "@/components/seo/DiffReview";
import { NewArticleReview, type NewArticleDoc } from "@/components/seo/NewArticleReview";
import { DraftDiagrams, type DraftDiagram } from "@/components/editorial/DraftDiagrams";
import { ClaimPilotPanel } from "@/components/editorial/ClaimPilotPanel";
import { DesktopEvidencePanel } from "@/components/editorial/DesktopEvidencePanel";
import { desktopEvidenceForDraft } from "@/lib/lab/desktop-evidence";
import { NewsReview } from "@/components/news/NewsReview";
import { newsArticleForDraft } from "@/lib/news/service";
import { labTranscriptOf } from "@/lib/editorial/lab-transcript";
import { claimPilotView, showPilotPanel } from "@/lib/editorial/claim-pilot";
import { markdownToHtml } from "@/lib/mdx/html";
import { getDraft } from "@/lib/seo-intel/drafts";
import { UUID } from "@/lib/seo-intel/http";
import { listSubmissions } from "@/lib/seo-intel/submission";
import { siteOrigin } from "@/lib/seo-intel/urls";

export const metadata = { title: "Review draft" };

const hoursSince = (v: unknown) => Math.round((Date.now() - new Date(String(v)).getTime()) / 3_600_000);

export default async function DraftPage({ params }: { params: Promise<{ draftId: string }> }) {
  const { draftId } = await params;
  if (!UUID.test(draftId)) notFound();
  const d = await getDraft(draftId);
  if (!d) notFound();
  const db = await getDb();
  const ids = d.recommendation_ids;
  const evidence: Record<string, { label: string; detail: string }> = {};
  if (ids.length) {
    const recs = rowsOf<{ id: string; category: string; problem: string }>(await db.execute(sql`select id, category, problem from seo_recommendations where id = any(${`{${ids.join(",")}}`}::uuid[])`));
    for (const r of recs) evidence[`rec:${r.id}`] = { label: `Recommendation (${r.category.replace(/_/g, " ")})`, detail: r.problem };
    const ev = rowsOf<{ id: string; metric: string; period: string; value: number | null; value_text: string | null; source: string }>(await db.execute(sql`select id, metric, period, value, value_text, source from seo_recommendation_evidence where recommendation_id = any(${`{${ids.join(",")}}`}::uuid[])`));
    for (const e of ev) evidence[`ev:${e.id}`] = { label: `${e.metric.replace(/_/g, " ")} (${e.period}, ${e.source.toUpperCase()})`, detail: e.value_text ?? (e.value === null ? "" : String(Number(e.value) < 1 && Number(e.value) > 0 ? `${(Number(e.value) * 100).toFixed(2)}%` : Number(e.value).toLocaleString("en"))) };
  }
  const submissions: SubmissionRow[] = await listSubmissions(db, { articleId: d.article_id, draftId: d.id });
  const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
  // v3: the run summary the seo-agent keeps for this thread (thread id = draft id). Absent for legacy drafts.
  const [run] = d.thread_id ? rowsOf<{ status: string; outcome: string | null; current_node: string | null; error: string | null; cost_usd: number }>(await db.execute(sql`select status, outputs->>'outcome' as outcome, current_step as current_node, error, cost_usd from seo_flow_runs where draft_id = ${d.id} order by started_at desc limit 1`)) : [];
  // KAN-127: the lab's per-block transcript (crew draft: document.lab_transcript; Git article: document.lab.transcript).
  const labTranscript = labTranscriptOf(d.document);
  const runStrip = run ? <AgentRunStatus threadId={d.id} initial={{ status: run.status, outcome: run.outcome, currentNode: run.current_node, error: run.error, costUsd: Number(run.cost_usd) }} /> : null;
  if (d.kind === "new_article") {
    const doc = (typeof d.document === "string" ? JSON.parse(d.document) : d.document) as NewArticleDoc | null;
    // News desk drafts get the news review (sources/claims, similarity, gates, score breakdown, cover, slots).
    const news = doc && (doc as { news?: unknown }).news ? await newsArticleForDraft(d.id, db) : null;
    if (news && doc) {
      const categories = rowsOf<{ slug: string; label: string }>(await db.execute(sql`select slug, label from category order by sort, slug`));
      return (
        <>
          {runStrip}
          <NewsReview
            draft={{ id: d.id, status: d.status, flags: d.flags, failureReason: (d.failure_reason as string | null) ?? null, ageHours: hoursSince(d.created_at) }}
            doc={doc as never}
            html={doc.body_mdx ? await markdownToHtml(doc.body_mdx.slice(0, 200_000)) : ""}
            news={JSON.parse(JSON.stringify(news))}
            categories={categories}
            editorUrl={`/admin/posts/${d.article_id}`}
            livePath={d.status === "published" ? d.article.path : null}
          />
        </>
      );
    }
    // D-209: the draft's technical diagrams, with their draw.io files to download, open and replace; D-348: every
    // pipeline image of the draft, with why it was planned, where it came from, what it cost, its Mermaid source and Regenerate.
    const diagrams: DraftDiagram[] = d.calendar_id
      ? (await (await import("@/lib/editorial/draft-images")).listDraftImages(String(d.calendar_id), d.id, db)).map((i) => {
          const s = (i.diagramSource ?? {}) as { format?: string; title?: string; drawio?: { filename?: string }; editedBy?: string; spec?: { title?: string }; mermaid?: string };
          const g = i.generation as { plan?: { reason?: string }; provenance?: { detail?: string; disclosure?: string | null }; costUsd?: number | null; durationMs?: number | null; history?: unknown[]; personChose?: boolean };
          return {
            id: i.id,
            assetType: i.assetType,
            section: i.section?.heading ?? null,
            status: i.status,
            src: i.src,
            alt: i.alt,
            width: i.width,
            height: i.height,
            note: i.note,
            format: s.format ?? null,
            title: s.title ?? s.spec?.title ?? null,
            filename: s.drawio?.filename ?? null,
            editedBy: s.editedBy ?? null,
            mermaid: typeof s.mermaid === "string" ? s.mermaid : null,
            reason: g.plan?.reason ?? null,
            provenance: g.provenance?.detail ?? null,
            disclosure: g.provenance?.disclosure ?? null,
            costUsd: typeof g.costUsd === "number" ? g.costUsd : null,
            durationMs: typeof g.durationMs === "number" ? g.durationMs : null,
            versions: Array.isArray(g.history) ? g.history.length : 0,
            personChose: g.personChose === true,
          };
        })
      : [];
    // KAN-238: the claim verification pilot (lib/editorial/claim-pilot.ts), when it is on or the draft was in it.
    const pilot = await claimPilotView(d.id, { db });
    // KAN-252 (D-452): evidence from the worker-4 Lab desktop, judged against this draft's revision now.
    const desktop = await desktopEvidenceForDraft(d.id, { db });
    return (
      <>
        {runStrip}
        <NewArticleReview draft={{ id: d.id, status: d.status, flags: d.flags, failureReason: (d.failure_reason as string | null) ?? null, calendarId: d.calendar_id ? String(d.calendar_id) : null }} doc={doc} html={doc?.body_mdx ? await markdownToHtml(doc.body_mdx.slice(0, 200_000)) : ""} editorUrl={`/admin/posts/${d.article_id}`} labTranscript={labTranscript} />
        {showPilotPanel(pilot) && <ClaimPilotPanel draftId={d.id} view={pilot} />}
        {desktop.runs.length > 0 && <DesktopEvidencePanel currentRevision={desktop.currentRevision} runs={desktop.runs} />}
        {diagrams.length > 0 && <DraftDiagrams diagrams={diagrams} editable={["draft", "review"].includes(d.article.status) && !["scheduled", "publishing", "published"].includes(d.status)} />}
      </>
    );
  }
  return (
    <>
    {runStrip}
    <DiffReview
      draft={{ id: d.id, status: d.status, changes: d.changes, flags: d.flags, summary: (d.summary as string | null) ?? null, failureReason: (d.failure_reason as string | null) ?? null, verification: (d.verification as never) ?? null, scheduledFor: iso(d.scheduled_for), decidedBy: (d.decided_by as string | null) ?? null, decidedAt: iso(d.decided_at), substantive: (d.substantive as boolean | null) ?? null, categories: (d.categories as string[]) ?? [] }}
      article={{ id: d.article_id, title: d.article.title, path: d.article.path, collection: d.article.collection, liveUrl: `${siteOrigin().origin}${d.article.path}` }}
      base={d.base_snapshot}
      evidence={evidence}
      submissions={submissions}
      labTranscript={labTranscript}
    />
    </>
  );
}
