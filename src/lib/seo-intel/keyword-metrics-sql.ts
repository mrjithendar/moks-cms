import { sql } from "drizzle-orm";
import { DEFAULT_SEO_SETTINGS } from "./settings";

/** A DataForSEO market: location code and language code (Settings → Integrations → DataForSEO). */
export type Market = { locationCode: number; languageCode: string };

/**
 * seo_keyword_metrics with one row per query (D-351), for every reader that joins on the query. Since migration 0102 a
 * keyword keeps one row per market it was bought for; a reader takes the given market's row, or by default the market
 * saved in the SEO settings (read in the same query, so it needs no settings plumbing and sees what the jobs see), and
 * falls back to the most recently fetched row of any other market. Use it where the table name stood:
 * `from ${keywordMetricsSql()} km`.
 */
export function keywordMetricsSql(market?: Market | null) {
  const d = DEFAULT_SEO_SETTINGS.dataforseo;
  const location = market
    ? sql`${market.locationCode}::int`
    : sql`coalesce((select (s.value->'dataforseo'->>'locationCode')::int from setting s where s.key = 'seo'), ${d.locationCode}::int)`;
  const language = market
    ? sql`${market.languageCode}::text`
    : sql`coalesce((select s.value->'dataforseo'->>'languageCode' from setting s where s.key = 'seo'), ${d.languageCode}::text)`;
  return sql`(select distinct on (m.query) m.* from seo_keyword_metrics m order by m.query, (m.location_code = ${location} and m.language_code = ${language}) desc, m.fetched_at desc)`;
}
