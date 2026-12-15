import { sql, type SQL } from "drizzle-orm";

/**
 * D-283 (KAN-104 E): a calendar item's source in SQL, the same rule as `sourceOf` in seo-intel/calendar.ts (what the
 * Calendar shows), so Results, the metrics and the reports label an item as the Calendar does. Before it an item with
 * no brief source was "Editorial idea" (or "Search Console") on the Calendar, "Unknown" in Results, "manual" in the
 * metrics and its kind in the reports; "ask" and "promotion" showed raw outside the Calendar.
 *
 * `alias` is the seo_editorial_calendar alias in the query (a fixed identifier, never user input).
 */
export const CALENDAR_SOURCE_KEYS = ["ml", "analytics", "x", "news", "discovery", "manual", "git"] as const;
export const AI_SOURCE_KEYS = ["ask", "promotion"] as const;

/**
 * `splitAi` (D-322, the owner: "AI make 2 separate: Ask the Blog and Promotion"): the Calendar list and its Source
 * filter keep `ask` and `promotion` apart. Recorded outcomes, the reports and the drafting flows' `source:ai` skill tag
 * keep the one `ai` key, so nothing stored changes.
 */
export function calendarSourceSql(alias: string, { splitAi = false }: { splitAi?: boolean } = {}): SQL {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`bad alias ${alias}`);
  const list = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");
  return sql.raw(
    `(case when ${alias}.brief ->> 'source' in (${list(CALENDAR_SOURCE_KEYS)}) then ${alias}.brief ->> 'source'` +
      ` when ${alias}.brief ->> 'source' in (${list(AI_SOURCE_KEYS)}) then ${splitAi ? `${alias}.brief ->> 'source'` : "'ai'"}` +
      ` when ${alias}.kind = 'measured' then 'measured' else 'editorial' end)`,
  );
}
