import { runtimeEnv } from "@/lib/runtime-env";
import { latestIndexingAudit, type ReportRow } from "./audit";
import { BING_KEY_ENV, indexingConfig, PROVIDERS, type Provider } from "./config";
import { indexingOverview, providerReadiness, type IndexingOverview } from "./queue";
import { getProtectionSettings, type ProtectionSettings } from "./settings";

/**
 * KAN-221 (D-426): what Settings → AI & SEO → IndexNow → Indexing protection and GET /api/admin/seo/indexing show.
 * Names of settings only, never a key's value.
 */
export type IndexingProtectionData = {
  settings: ProtectionSettings;
  pausedByEnv: boolean;
  sendingEnabled: boolean;
  providers: Record<Provider, { configured: boolean; why: string | null; dailyQuota: number; usedLast24h: number }>;
  bingKeyName: string;
  overview: IndexingOverview | null;
  audit: { scanId: string; finishedAt: string | null; pages: number; rows: ReportRow[] } | null;
  error: string | null;
};

export async function loadIndexingProtection(given?: Record<string, string | undefined>): Promise<IndexingProtectionData> {
  const env = await runtimeEnv(given);
  const cfg = indexingConfig(env);
  const settings = await getProtectionSettings();
  const ready = await providerReadiness(cfg).catch(() => ({ indexnow: { configured: false, why: "IndexNow could not be read." }, bing: { configured: cfg.bingConfigured, why: null } }));
  let overview: IndexingOverview | null = null;
  let error: string | null = null;
  try {
    overview = await indexingOverview(undefined, env);
  } catch {
    error = "The submission queue could not be read (is migration 0135 applied?).";
  }
  const audit = await latestIndexingAudit().catch(() => null);
  const providers = {} as IndexingProtectionData["providers"];
  for (const p of PROVIDERS) providers[p] = { ...ready[p], dailyQuota: cfg.providers[p].dailyQuota, usedLast24h: overview?.quota[p].usedLast24h ?? 0 };
  return { settings, pausedByEnv: cfg.pausedByEnv, sendingEnabled: cfg.sendingEnabled, providers, bingKeyName: BING_KEY_ENV, overview, audit, error };
}
