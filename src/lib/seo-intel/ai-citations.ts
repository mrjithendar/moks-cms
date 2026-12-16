import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { AiProvider } from "./ai-visibility";
import { addDays } from "./sqlutil";

/**
 * Phase 14 (D-360): AI citations per article. The weekly AI visibility job already stores, per prompt, assistant and
 * day, which of the site's URLs an answer cited (`seo_ai_answers.cited_urls`). Here those URLs are matched to articles
 * by path (`seo_url_map`), so each published Calendar article shows how often assistants cited it, which ones, when it
 * was last cited, and where a citation was lost. No new request is made and nothing is bought.
 *
 * A citation counts as lost only with enough history to say so: the article was cited in at least MIN_CITED earlier
 * answers of that prompt and assistant, and not in its latest LOST_AFTER answers (errors and "no AI Overview" days are
 * not answers). One quiet week is never reported.
 */

/** How far back answers are read. */
export const CITATION_DAYS = 56;
/** Earlier citing answers needed before a loss is reported. */
export const MIN_CITED = 2;
/** Latest answers that must all leave the article out. */
export const LOST_AFTER = 2;

export const PROVIDER_LABEL: Record<AiProvider, string> = { claude: "Claude", chatgpt: "ChatGPT", perplexity: "Perplexity", gemini: "Gemini", google_ai_overview: "Google AI Overview" };

export type CitationAnswer = { promptId: string; prompt: string; provider: AiProvider; runOn: string; cited: boolean };
export type LostCitation = { prompt: string; provider: AiProvider; lastCitedOn: string };
export type ArticleCitations = {
  /** Answers (any prompt, any assistant) that cited the article in the window. */
  citedAnswers: number;
  /** Answers of the prompts and assistants that have cited it at least once in the window. */
  answers: number;
  prompts: number;
  providers: AiProvider[];
  lastCitedOn: string | null;
  lost: LostCitation[];
};

/** One article's citations from its answers (pure): the answers of every prompt and assistant that cited it at least once. */
export function summarizeCitations(rows: CitationAnswer[]): ArticleCitations {
  const pairs = new Map<string, CitationAnswer[]>();
  for (const r of rows) {
    const k = `${r.promptId}\u0000${r.provider}`;
    const list = pairs.get(k) ?? [];
    list.push(r);
    pairs.set(k, list);
  }
  const cited = rows.filter((r) => r.cited);
  const lost: LostCitation[] = [];
  for (const list of pairs.values()) {
    list.sort((a, b) => a.runOn.localeCompare(b.runOn));
    const latest = list.slice(-LOST_AFTER);
    const earlier = list.slice(0, -LOST_AFTER).filter((a) => a.cited);
    if (latest.length === LOST_AFTER && latest.every((a) => !a.cited) && earlier.length >= MIN_CITED) {
      lost.push({ prompt: list[0]!.prompt, provider: list[0]!.provider, lastCitedOn: earlier[earlier.length - 1]!.runOn });
    }
  }
  lost.sort((a, b) => b.lastCitedOn.localeCompare(a.lastCitedOn) || a.prompt.localeCompare(b.prompt));
  return {
    citedAnswers: cited.length,
    answers: rows.length,
    prompts: new Set(cited.map((r) => r.promptId)).size,
    providers: [...new Set(cited.map((r) => r.provider))].sort(),
    lastCitedOn: cited.reduce<string | null>((m, r) => (m === null || r.runOn > m ? r.runOn : m), null),
    lost,
  };
}

/** A cited URL's path, as `seo_url_map.path` holds it: no host, query, fragment or trailing slash. */
const PATH_OF = (col: ReturnType<typeof sql>) => sql`rtrim(regexp_replace(regexp_replace(${col}, '^[a-z]+://[^/]+', '', 'i'), '[?#].*$', ''), '/')`;

/**
 * Citations per article for `postIds`, over the CITATION_DAYS days to `today`. Articles never cited are absent. One
 * query; the answers read are only those of prompt and assistant pairs that cited one of the articles.
 */
export async function aiCitationsByArticle(postIds: string[], today: string, db?: Db): Promise<Map<string, ArticleCitations>> {
  const out = new Map<string, ArticleCitations>();
  if (!postIds.length) return out;
  db ??= await getDb();
  const since = addDays(today, -(CITATION_DAYS - 1));
  const ids = sql.join(postIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = rowsOf<{ article_id: string; prompt_id: string; prompt: string; provider: AiProvider; run_on: string; cited: boolean }>(
    await db.execute(sql`
      with ans as (
        select a.id, a.prompt_id, a.provider, a.run_on, a.cited_urls from seo_ai_answers a
        where a.run_on between ${since} and ${today} and a.error is null),
      hits as (
        select distinct ans.id, m.article_id
        from ans cross join lateral jsonb_array_elements_text(ans.cited_urls) u(url)
        join seo_url_map m on rtrim(m.path, '/') = ${PATH_OF(sql`u.url`)}
        where m.article_id in (${ids})),
      pairs as (select distinct h.article_id, a.prompt_id, a.provider from hits h join ans a on a.id = h.id)
      select pr.article_id::text, a.prompt_id::text, p.prompt, a.provider, a.run_on::text,
        exists (select 1 from hits h where h.id = a.id and h.article_id = pr.article_id) as cited
      from pairs pr
      join ans a on a.prompt_id = pr.prompt_id and a.provider = pr.provider
      join seo_ai_prompts p on p.id = a.prompt_id
      order by pr.article_id, a.prompt_id, a.provider, a.run_on`),
  );
  const byArticle = new Map<string, CitationAnswer[]>();
  for (const r of rows) {
    const list = byArticle.get(r.article_id) ?? [];
    list.push({ promptId: r.prompt_id, prompt: r.prompt, provider: r.provider, runOn: r.run_on, cited: Boolean(r.cited) });
    byArticle.set(r.article_id, list);
  }
  for (const [id, list] of byArticle) out.set(id, summarizeCitations(list));
  return out;
}
