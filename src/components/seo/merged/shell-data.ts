import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SyncPill } from "@/components/seo/SeoShell";
import { sourceStatus } from "@/lib/seo-intel/queries";
import { getSeoSettings } from "@/lib/seo-intel/settings";

const ago = (iso: string | null) => {
  if (!iso) return "never";
  const h = Math.round((Date.now() - Date.parse(iso)) / 3_600_000);
  return h < 1 ? "just now" : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
};

/** Sync pill, Search Console property and review count for Search & traffic's view controls (Dashboard → Search & traffic). */
export async function shellData(): Promise<{ reviewCount: number; property: string | null; sync: SyncPill }> {
  try {
    const db = await getDb();
    const s = await getSeoSettings();
    const [gsc, ga4] = await Promise.all([sourceStatus(db, s, "gsc"), sourceStatus(db, s, "ga4")]);
    const order = ["error", "stale", "no_data", "never_synced", "disconnected", "ok"] as const;
    const worst = [gsc, ga4].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))[0]!;
    const [n] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_drafts d join post p on p.id = d.article_id and p.deleted_at is null where d.status = 'ready_for_review'`));
    const label = worst.state === "ok" ? `Synced ${ago(gsc.lastSuccessAt)}` : worst.state === "stale" ? "Stale data" : worst.state === "no_data" ? `No ${worst.source === "ga4" ? "GA4" : "Search Console"} data` : worst.state === "error" ? "Sync error" : worst.state === "never_synced" ? "Not synced yet" : "Not connected";
    // A sync that read no data shows like stale data (amber); its label and the detail say which.
    return { reviewCount: Number(n?.n ?? 0), property: s.google.gscProperty || null, sync: { state: worst.state === "no_data" ? "stale" : worst.state, label, detail: `${gsc.message} ${ga4.message}` } };
  } catch {
    return { reviewCount: 0, property: null, sync: { state: "error", label: "Status unavailable", detail: "" } };
  }
}
