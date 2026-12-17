import { runtimeEnv } from "@/lib/runtime-env";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { DIST_CHANNELS, distributionConfig, type ChannelState, type DistChannel } from "./config";
import { getDistributionSettings, listDeliveries, listReceipts, type Delivery, type DistributionSettings, type ReceiptRow } from "./store";

/**
 * KAN-224 (D-429): what Editorial settings → Promotion → Distribution and GET /api/admin/seo/distribution show.
 * Channel availability by setting names only, never a credential's value; receipts carry counts, never addresses.
 */
export type DistributionData = {
  settings: DistributionSettings;
  pausedByEnv: boolean;
  liveAdapters: boolean;
  channels: ChannelState[];
  rates: Record<DistChannel, number>;
  deliveries: Delivery[];
  receipts: ReceiptRow[];
  articles: { id: string; title: string; path: string }[];
  followUps: number;
  error: string | null;
};

export async function loadDistribution(given?: Record<string, string | undefined>, db?: Db): Promise<DistributionData> {
  const cfg = distributionConfig(await runtimeEnv(given));
  const base = { pausedByEnv: cfg.pausedByEnv, liveAdapters: cfg.liveAdapters, channels: DIST_CHANNELS.map((c) => cfg.channels[c]), rates: cfg.rates };
  try {
    const d = db ?? (await getDb());
    const [settings, deliveries, receipts] = await Promise.all([getDistributionSettings(d), listDeliveries(d, { limit: 100 }), listReceipts(d, { limit: 50 })]);
    const articles = rowsOf<{ id: string; title: string; path: string }>(
      await d.execute(sql`select id, title, '/' || collection || '/' || slug as path from post where status = 'published' and deleted_at is null and published_at <= now() order by published_at desc limit 50`),
    );
    return { ...base, settings, deliveries, receipts, articles, followUps: deliveries.filter((x) => x.followUpRequired).length, error: null };
  } catch {
    return { ...base, settings: { paused: false }, deliveries: [], receipts: [], articles: [], followUps: 0, error: "Distribution could not be read (is migration 0138 applied?)." };
  }
}
