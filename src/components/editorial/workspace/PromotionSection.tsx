import Link from "@/components/admin/AdminLink";
import { Notices } from "@/components/admin/Notices";
import { PagePicker } from "@/components/admin/PagePicker";
import { Card } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { Badge, type Tone } from "@/components/seo/badges";
import { CopyText } from "@/components/seo/CopyText";
import { PromoDraftEditor } from "@/components/seo/PromoDraftEditor";
import { Empty, fmtInt, fmtWhen } from "@/components/seo/ui";
import { calendarSectionHref, isPromotionView, keepOf, PROMOTION_KEYS, PROMOTION_VIEWS, type PromotionView } from "@/lib/editorial/calendar-address-keys";
import { orchestrator } from "@/lib/seo-agent/endpoint";
import { redditState } from "@/lib/seo-intel/promotion/reddit";
import { getPromotionSettings } from "@/lib/seo-intel/promotion/settings";
import { listIdeas, listOpportunities, promotionCounts, type Idea, type Opportunity, type PromotedArticle } from "@/lib/seo-intel/promotion/store";
import { promotionPlan, type Strategy } from "@/lib/seo-intel/promotion/strategies";
import { settingsHref } from "@/lib/settings-areas";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const OWN = Object.values(PROMOTION_KEYS) as string[];

/** What the panel lists: one of Promotion's views, chosen with its Show picker (Phase 03; menu sub-items before). */
type Show = PromotionView;

/** A view's label ("Posts to review"), for the page's title. */
export const promotionViewLabel = (show: Show) => PROMOTION_VIEWS.find(([v]) => v === show)![1];

const BAND: Record<Opportunity["band"], Tone> = { high: "green", medium: "blue", low: "gray" };
const STATUS: Record<Opportunity["status"], [Tone, string]> = { open: ["gray", "No draft yet"], drafted: ["violet", "Draft to review"], posted: ["green", "Posted"], dismissed: ["gray", "Dismissed"] };

function OpportunityCard({ o }: { o: Opportunity }) {
  const [tone, label] = STATUS[o.status];
  return (
    <li className="rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-fg">{o.label}</span>
        <Badge t={BAND[o.band]} title="Score from the article, Search Console clicks and matching Reddit threads. It orders channels; it is not a forecast.">Score {fmtInt(o.score)} · {o.band}</Badge>
        <Badge t={tone}>{label}</Badge>
        {o.editedBy && o.status === "drafted" && <span className="text-xs text-fg-subtle">edited by {o.editedBy}</span>}
      </div>
      {o.reasons.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-fg-muted">{o.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      {o.threads.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-fg-muted">Related Reddit threads ({o.threads.length})</summary>
          <ul className="mt-1 space-y-1 pl-5">
            {o.threads.map((t) => (
              <li key={t.url} className="[overflow-wrap:anywhere]">
                <a className="underline" href={t.url} target="_blank" rel="noopener noreferrer">r/{t.community}: {t.title}</a> <span className="text-xs text-fg-subtle">({fmtInt(t.score)} upvotes, {fmtInt(t.comments)} comments)</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {o.status === "posted" && <p className="mt-2 text-sm text-fg-muted">Posted {fmtWhen(o.postedAt)}{o.postedUrl && <> · <a className="underline [overflow-wrap:anywhere]" href={o.postedUrl} target="_blank" rel="noopener noreferrer">{o.postedUrl}</a></>}</p>}
      {o.flags.length > 0 && o.status === "drafted" && <ul className="mt-2 space-y-0.5 text-xs text-warning">{o.flags.map((f) => <li key={f}>Check: {f}</li>)}</ul>}
      {o.draftNotes && o.status === "drafted" && <p className="mt-2 text-xs text-fg-subtle">Note from the draft: {o.draftNotes}</p>}
      {o.status === "open" ? (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-fg-muted">Write it yourself</summary>
          <p className="mt-1 text-xs text-fg-subtle">{o.guidance}</p>
          <PromoDraftEditor id={o.id} label={o.label} hasTitle={o.hasTitle} title={o.draftTitle} body={o.draftBody} maxChars={o.maxChars} link={o.link} postUrl={o.postUrl} status={o.status} />
        </details>
      ) : (
        <>
          {o.status === "drafted" && <p className="mt-2 text-xs text-fg-subtle">{o.guidance}</p>}
          <PromoDraftEditor id={o.id} label={o.label} hasTitle={o.hasTitle} title={o.draftTitle} body={o.draftBody} maxChars={o.maxChars} link={o.link} postUrl={o.postUrl} status={o.status} />
        </>
      )}
    </li>
  );
}

/** One strategy: what it is, how to do it, and the articles it applies to now, with the action that carries it out. */
function StrategyCard({ s, canRun, showHref }: { s: Strategy; canRun: boolean; showHref: (show: Show) => string }) {
  const action = (i: Strategy["items"][number]) => {
    switch (s.id) {
      case "evergreen":
        return <ApiButton url="/api/admin/seo/promotion/reshare" body={{ articleId: i.articleId }} label="Reshare" confirm={canRun ? "Reopen this article's channels and draft fresh posts with Claude? Nothing is posted." : "Reopen this article's channels so you can write fresh posts? Nothing is posted."} />;
      case "refresh":
        return <ApiButton url="/api/admin/seo/drafts" body={{ articleId: i.articleId, mode: "regenerate", extra: [{ id: "refresh-freshness", category: "freshness", problem: "Search clicks are falling: check that commands, versions, links and facts are current, and fix what is outdated." }, { id: "refresh-title-meta", category: "title_meta", problem: "Search clicks are falling: make the title and meta description match what searchers look for now." }] }} label="Refresh first" confirm="Send this article for an AI review (a model cost)? The draft waits in the review queue." />;
      case "launch":
        return canRun ? <ApiButton url="/api/admin/seo/promotion/run" body={{ kind: "opportunities", articleId: i.articleId }} label="Draft posts" confirm="Score channels for this article and draft posts with Claude?" /> : <Link className="link text-sm" href={showHref("drafts")}>Posts to review</Link>;
      case "syndicate":
        return <Link className="link text-sm" href={showHref("opportunities")}>dev.to / Hashnode drafts</Link>;
      case "community":
        return i.url ? <a className="link text-sm" href={i.url} target="_blank" rel="noopener noreferrer">Open thread ↗</a> : null;
      case "internal":
        return <Link className="link text-sm" href="/admin/links/suggestions">Link suggestions</Link>;
      default:
        return null;
    }
  };
  return (
    <Card>
      <h4 className="text-base font-semibold text-fg">{s.title}</h4>
      <p className="mt-1 text-sm text-fg-muted">{s.summary}</p>
      <p className="mt-1 text-xs text-fg-subtle">How: {s.how}</p>
      {s.digest ? (
        <div className="mt-3"><CopyText text={s.digest} label="Copy the issue" /></div>
      ) : s.items.length ? (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {s.items.map((i, n) => (
            <li key={`${i.articleId}-${n}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <Link className="text-sm font-medium text-fg hover:underline [overflow-wrap:anywhere]" href={i.path} target="_blank">{i.title}</Link>
                <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">{i.why}</p>
              </div>
              {action(i)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-fg-subtle">Nothing to do here right now.</p>
      )}
    </Card>
  );
}

function ArticleCard({ a, canRun }: { a: PromotedArticle; canRun: boolean }) {
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-base font-semibold text-fg [overflow-wrap:anywhere]"><Link className="underline" href={a.path}>{a.title}</Link></h4>
          <p className="text-xs text-fg-subtle">Published {fmtWhen(a.publishedAt)} · <Link className="underline" href={`/admin/posts/${a.articleId}`}>Open in editor</Link></p>
        </div>
        {canRun && <ApiButton url="/api/admin/seo/promotion/run" body={{ kind: "opportunities", articleId: a.articleId }} label="Re-score and draft posts" confirm="Re-score this article's channels and draft posts with Claude? Drafts you edited, posted or dismissed are kept." />}
      </div>
      <ul className="mt-3 space-y-3">{a.opportunities.map((o) => <OpportunityCard key={o.id} o={o} />)}</ul>
    </Card>
  );
}

function IdeaCard({ idea }: { idea: Idea }) {
  const url = `/api/admin/seo/promotion/ideas/${idea.id}`;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <Badge t={BAND[idea.band]} title="From verified evidence only: Search Console impressions and Reddit threads. It orders ideas; it is not a forecast.">Score {fmtInt(idea.score)} · {idea.band}</Badge>
        <Badge t="gray">{idea.source === "mixed" ? "Search Console + Reddit" : idea.source === "reddit" ? "Reddit" : "Search Console"}</Badge>
        {idea.status === "saved" && <Badge t="blue">Saved</Badge>}
        {idea.status === "sent" && <Badge t="green">On the calendar</Badge>}
        {idea.status === "dismissed" && <Badge t="gray">Dismissed</Badge>}
      </div>
      <h4 className="mt-2 text-base font-semibold text-fg [overflow-wrap:anywhere]">{idea.title}</h4>
      {idea.angle && <p className="mt-1 text-sm text-fg-muted">{idea.angle}</p>}
      {idea.targetQuery && <p className="mt-1 text-xs text-fg-subtle">Target query: {idea.targetQuery}</p>}
      {idea.outline.length > 0 && <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-sm text-fg-muted">{idea.outline.map((h) => <li key={h}>{h}</li>)}</ol>}
      <p className="mt-3 text-xs font-semibold text-fg-subtle">Why (evidence)</p>
      <ul className="mt-1 space-y-1 text-sm text-fg-muted">
        {idea.signals.map((s) => (
          <li key={`${s.type}:${s.label}`} className="[overflow-wrap:anywhere]">
            {s.type === "reddit" ? (
              <>{s.url ? <a className="underline" href={s.url} target="_blank" rel="noopener noreferrer">{s.label}</a> : s.label} <span className="text-xs text-fg-subtle">({fmtInt(s.score ?? 0)} upvotes, {fmtInt(s.comments ?? 0)} comments)</span></>
            ) : (
              <>Search Console {s.type === "gsc_topic" ? "topic" : "query"} “{s.label}” <span className="text-xs text-fg-subtle">({fmtInt(s.impressions ?? 0)} impressions in 28 days{s.position !== null && s.position !== undefined ? `, position ${s.position}` : ""})</span></>
            )}
          </li>
        ))}
      </ul>
      {idea.channels.length > 0 && <p className="mt-2 flex flex-wrap items-center gap-1 text-xs text-fg-subtle">Would promote on: {idea.channels.map((c) => <Badge key={c.id}>{c.label}</Badge>)}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {idea.status === "sent" ? (
          <Link className="text-sm underline" href={`/admin/calendar?status=all&q=${encodeURIComponent(idea.title.slice(0, 80))}#list-h`}>On the editorial calendar</Link>
        ) : (
          <>
            <ApiButton url={url} method="PATCH" body={{ action: "calendar" }} label="Add to editorial calendar" variant="primary" />
            {idea.status === "new" && <ApiButton url={url} method="PATCH" body={{ action: "save" }} label="Save for later" />}
            {idea.status === "dismissed" ? <ApiButton url={url} method="PATCH" body={{ action: "restore" }} label="Restore" /> : <ApiButton url={url} method="PATCH" body={{ action: "dismiss" }} label="Dismiss" />}
          </>
        )}
      </div>
    </Card>
  );
}

type Filters = { show: Show; dismissed: boolean; ideas: "dismissed" | "sent" | undefined };

/** The section's filters from the Calendar page's address (its `p…` keys). */
export function promotionFiltersOf(raw: Raw): Filters {
  const show = first(raw[PROMOTION_KEYS.show]);
  const ideas = first(raw[PROMOTION_KEYS.ideas]);
  return {
    show: isPromotionView(show) ? show : "strategies",
    dismissed: first(raw[PROMOTION_KEYS.status]) === "dismissed",
    ideas: ideas === "dismissed" || ideas === "sent" ? ideas : undefined,
  };
}

/** True when the address carries any of the section's keys (it then opens). */
export const promotionRequested = (raw: Raw) => OWN.some((k) => first(raw[k]));

export type PromotionSectionData = {
  f: Filters;
  settings: Awaited<ReturnType<typeof getPromotionSettings>>;
  counts: Awaited<ReturnType<typeof promotionCounts>>;
  redditConfigured: boolean;
  crewai: boolean;
  articles: PromotedArticle[];
  ideas: Idea[];
  plan: Strategy[];
};

/** Only the list the address asks for is loaded, as on the old page; the counts are always loaded for the summary. */
export async function loadPromotion(raw: Raw): Promise<PromotionSectionData> {
  const f = promotionFiltersOf(raw);
  const [settings, counts, reddit, orch] = await Promise.all([getPromotionSettings(), promotionCounts(), redditState(), orchestrator()]);
  const articles =
    f.show === "drafts" ? await listOpportunities({ status: "drafted" }) : f.show === "opportunities" ? await listOpportunities({ status: f.dismissed ? "dismissed" : "open" }) : f.show === "posted" ? await listOpportunities({ status: "posted" }) : [];
  const ideas = f.show === "ideas" ? await listIdeas({ status: f.ideas }) : [];
  const plan = f.show === "strategies" ? await promotionPlan() : [];
  return { f, settings, counts, redditConfigured: reddit.configured, crewai: orch === "crewai", articles, ideas, plan };
}

/**
 * Editorial → Calendar → Promotion (D-314; was /admin/promotion): where each published article is worth sharing, with
 * posts drafted for the owner to edit and post, and ideas for new articles that already have an audience. Nothing is
 * posted automatically. Which list it shows is the address's `pshow`, chosen with the panel's view picker (Phase 03,
 * D-342; menu sub-items on 2026-12-15, before that a Show drop-down and tabs). Every box is stacked in one column.
 */
export function PromotionSection({ data, raw }: { data: PromotionSectionData; raw: Raw }) {
  const { f, settings, counts, articles, ideas, plan } = data;
  const keep = keepOf(raw, OWN);
  const canRun = settings.enabled && data.crewai;
  const showHref = (show: Show, extra: Record<string, string | null> = {}) => calendarSectionHref("promotion", keep, { [PROMOTION_KEYS.show]: show, ...extra });
  const glance = (show: Show, n: number, one: string, many: string) => (
    <Link className={`underline-offset-2 hover:underline ${f.show === show ? "font-semibold text-fg" : ""}`} href={showHref(show)} aria-current={f.show === show ? "page" : undefined}>
      {fmtInt(n)} {n === 1 ? one : many}
    </Link>
  );
  /** A sub-filter link (Content ideas: open, on the calendar, dismissed); the one in use is bold. */
  const sub = (href: string, label: string, on: boolean) => (
    <Link className={`underline ${on ? "font-semibold text-fg" : ""}`} href={href} aria-current={on ? "true" : undefined}>
      {label}
    </Link>
  );
  return (
    <section id="promotion" aria-labelledby="promotion-h" className="mb-6 scroll-mt-24">
      {/* The page's title names the view; this heading names it for the section's landmark. */}
      <h2 id="promotion-h" className="sr-only">
        {promotionViewLabel(f.show)}
      </h2>
      {/* The notices in one banner (UI plan phase 5, D-336). */}
      <Notices
        tone="neutral"
        className="mb-3"
        items={[
          ...(!settings.enabled ? [{ key: "off", title: "Promotion is switched off.", body: <>Turn it on in <Link className="underline" href={settingsHref("promotion")}>Settings → Promotion</Link>.</> }] : []),
          ...(settings.enabled && !data.crewai ? [{ key: "agent", title: "Runs need the SEO agent, which is disabled.", body: <>Promotion runs as CrewAI flows there. Add its endpoint in <Link href={settingsHref("seo-agent")} className="underline">Editorial → Settings</Link> to start runs from here.</> }] : []),
          ...(settings.enabled && !data.redditConfigured ? [{ key: "reddit", title: "Reddit is not connected,", body: <>so threads are not used as a signal. See <Link className="underline" href={settingsHref("promotion")}>Settings → Promotion</Link>.</> }] : []),
        ]}
      />

      {/* Phase 03 (D-342): the views are a Show picker in the panel, not menu sub-items or tabs. */}
      <PagePicker label="Promotion view" options={PROMOTION_VIEWS.map(([v, label]) => ({ id: v, label, href: showHref(v) }))} current={f.show} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {settings.enabled && (
          <p className="mr-auto flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted">
            {glance("drafts", counts.drafted, "post to review", "posts to review")}
            <span aria-hidden="true">·</span>
            {glance("opportunities", counts.open, "open opportunity", "open opportunities")}
            <span aria-hidden="true">·</span>
            {glance("posted", counts.posted, "posted", "posted")}
            <span aria-hidden="true">·</span>
            {glance("ideas", counts.ideas, "content idea", "content ideas")}
          </p>
        )}
        {canRun && (
          <span className="flex flex-wrap gap-2">
            <ApiButton url="/api/admin/seo/promotion/run" body={{ kind: "opportunities" }} label="Find opportunities" confirm="Score channels for the newest articles without opportunities and draft posts with Claude?" />
            <ApiButton url="/api/admin/seo/promotion/run" body={{ kind: "ideas" }} label="Suggest content ideas" confirm="Collect Search Console and Reddit signals and ask Claude for content ideas?" />
          </span>
        )}
      </div>

      <div className="mt-4">
        {f.show === "strategies" && (
          <>
            <p className="mb-3 text-sm text-fg-muted">Seven ways an article earns readers, each with the articles it applies to right now. Every action ends in drafts or links for you to review; nothing is posted automatically.</p>
            {/* One column, full width: the owner wants the boxes stacked, never side by side (2026-12-15). */}
            <div className="space-y-4">{plan.map((s) => <StrategyCard key={s.id} s={s} canRun={canRun} showHref={(v) => showHref(v)} />)}</div>
          </>
        )}

        {f.show === "drafts" && (
          <>
            <p className="mb-3 text-sm text-fg-muted">Drafted by Claude from the article, in each channel&apos;s style. Edit, copy, post it yourself, then mark it as posted.</p>
            {articles.length ? <div className="space-y-4">{articles.map((a) => <ArticleCard key={a.articleId} a={a} canRun={canRun} />)}</div> : <Empty>No drafts waiting. Use “Find opportunities”, or wait for the daily run after you publish an article.</Empty>}
          </>
        )}

        {f.show === "opportunities" && (
          <>
            <p className="mb-3 text-sm text-fg-muted">
              {f.dismissed ? "Dismissed opportunities. " : ""}Channels that scored below the drafting threshold ({settings.minScore}) or have not been drafted yet.{" "}
              {f.dismissed ? <Link className="underline" href={showHref("opportunities")}>Show open</Link> : <Link className="underline" href={showHref("opportunities", { [PROMOTION_KEYS.status]: "dismissed" })}>Show dismissed ({fmtInt(counts.dismissed)})</Link>}
            </p>
            {articles.length ? <div className="space-y-4">{articles.map((a) => <ArticleCard key={a.articleId} a={a} canRun={canRun} />)}</div> : <Empty>Nothing here.</Empty>}
          </>
        )}

        {f.show === "posted" && (
          <>
            <p className="mb-3 text-sm text-fg-muted">Posts you recorded as posted. Visits from them carry the tagged link&apos;s utm_source in your analytics.</p>
            {articles.length ? <div className="space-y-4">{articles.map((a) => <ArticleCard key={a.articleId} a={a} canRun={false} />)}</div> : <Empty>Nothing recorded as posted yet.</Empty>}
          </>
        )}

        {f.show === "ideas" && (
          <>
            <p className="mb-3 text-sm text-fg-muted">
              Articles worth writing because people are searching for or discussing the subject and the site has no article on it. Every idea lists the evidence it rests on. Show:{" "}
              {sub(showHref("ideas"), "open", !f.ideas)} · {sub(showHref("ideas", { [PROMOTION_KEYS.ideas]: "sent" }), "on the calendar", f.ideas === "sent")} · {sub(showHref("ideas", { [PROMOTION_KEYS.ideas]: "dismissed" }), "dismissed", f.ideas === "dismissed")}
            </p>
            {ideas.length ? <div className="space-y-4">{ideas.map((i) => <IdeaCard key={i.id} idea={i} />)}</div> : <Empty>No ideas here. Use “Suggest content ideas”, or wait for the weekly run.</Empty>}
          </>
        )}
      </div>
    </section>
  );
}
