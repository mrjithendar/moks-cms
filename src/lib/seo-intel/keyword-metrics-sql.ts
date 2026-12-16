import { sql, type SQL } from "drizzle-orm";
import { DEFAULT_SEO_SETTINGS } from "./settings";

/** A DataForSEO market: location code and language code (Settings → Integrations → DataForSEO). */
export type Market = { locationCode: number; languageCode: string };

/**
 * The market a reader reports on, as SQL expressions: the given market, or by default the market saved in the SEO
 * settings (read in the same query, so it needs no settings plumbing and sees what the jobs see).
 */
export function marketSql(market?: Market | null): { location: SQL; language: SQL } {
  const d = DEFAULT_SEO_SETTINGS.dataforseo;
  return {
    location: market
      ? sql`${market.locationCode}::int`
      : sql`coalesce((select (s.value->'dataforseo'->>'locationCode')::int from setting s where s.key = 'seo'), ${d.locationCode}::int)`,
    language: market
      ? sql`${market.languageCode}::text`
      : sql`coalesce((select s.value->'dataforseo'->>'languageCode' from setting s where s.key = 'seo'), ${d.languageCode}::text)`,
  };
}

/**
 * A condition that keeps only one market's rows of a table with location_code and language_code (seo_serp_ranks,
 * seo_keyword_metrics): `where ${inMarketSql("r")}`. Readers never mix markets (D-364).
 */
export function inMarketSql(alias: string, market?: Market | null): SQL {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`inMarketSql: not a table alias: ${alias}`);
  const { location, language } = marketSql(market);
  const a = sql.raw(alias);
  return sql`${a}.location_code = ${location} and ${a}.language_code = ${language}`;
}

/**
 * seo_keyword_metrics with one row per query (D-351), for every reader that joins on the query. A keyword keeps one
 * row per market it was bought for (migration 0102); a reader sees only the given market's rows, or by default the
 * market saved in the SEO settings. There is no fallback to another market's figures (D-364): a keyword not yet bought
 * for this market has no metrics. Use it where the table name stood: `from ${keywordMetricsSql()} km`.
 */
export function keywordMetricsSql(market?: Market | null) {
  return sql`(select distinct on (m.query) m.* from seo_keyword_metrics m where ${inMarketSql("m", market)} order by m.query, m.fetched_at desc)`;
}
