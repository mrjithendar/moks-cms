import "server-only";
import { log } from "../log";
import { getAgentSettings, type AgentDeps } from "./client";
import { docsAllowlist } from "./config";

/**
 * Documentation hosts the crews may fetch through this app (D-145): the built-in list, the deployment's
 * SEO_AGENT_DOCS_ALLOWLIST, and the extra hosts an admin saved in the agent's Settings (Agent limits → "Extra
 * documentation sites agents may read"). The agent keeps that setting (D6: kept by the agent, read by the web); before
 * this, a host saved there passed the agent's check and was then refused by this app's fetcher.
 */
export const EXTRA_HOSTS_SETTING = "SEO_AGENT_DOCS_ALLOWLIST";

const TTL_MS = 30_000; // the agent re-reads its own settings every 30 s (admin_settings REFRESH_SECONDS)
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

let cache: { at: number; hosts: string[] } | null = null;

/**
 * The extra hosts saved in the agent's Settings, asked at most every 30 seconds. When the agent cannot be asked, the
 * last answer is kept (none before the first one), so the built-in list still applies and a saved host is not lost
 * during a restart.
 */
export async function agentExtraDocsHosts(deps?: AgentDeps, now = Date.now()): Promise<string[]> {
  if (cache && now - cache.at < TTL_MS) return cache.hosts;
  try {
    const view = await getAgentSettings(deps);
    const field = (view?.groups ?? []).flatMap((g) => g.fields ?? []).find((f) => f.env === EXTRA_HOSTS_SETTING);
    const value = Array.isArray(field?.value) ? field.value : [];
    cache = { at: now, hosts: [...new Set(value.map((h) => String(h).trim().toLowerCase().replace(/\.$/, "")).filter((h) => HOST.test(h)))] };
  } catch (err) {
    log.warn("the SEO agent's extra documentation sites could not be read; the last known list applies", { operation: "docs_hosts", err });
    cache = { at: now, hosts: cache?.hosts ?? [] };
  }
  return cache.hosts;
}

/** Every documentation host this app's fetcher allows for the crews (a host also allows its subdomains). */
export async function docsHosts(deps?: AgentDeps): Promise<string[]> {
  return [...new Set([...docsAllowlist(deps?.env), ...(await agentExtraDocsHosts(deps))])];
}

/** Tests only. */
export function resetDocsHostsCache(): void {
  cache = null;
}
