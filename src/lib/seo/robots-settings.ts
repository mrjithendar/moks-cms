import "server-only";
import { eq } from "drizzle-orm";
import { siteUrl } from "@/config/site";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { broadcastInvalidate, onInvalidate } from "@/lib/cache-bus";
import { queueCdnPurge } from "@/lib/cdn-purge";
import { log } from "@/lib/log";
import { PostError, type Actor } from "@/lib/posts";
import { AI_CRAWLERS, aiCrawlerPolicy, mergeAiCrawlerPolicy, type AiCrawlerDecision, type AiCrawlerPolicy, type AiCrawlerSetting } from "./ai-crawlers";
import { effectiveAgentContent } from "./agent-settings";
import { blockingKey, blockingMessage, buildRobotsTxt, checkRobotsSettings, NON_PRODUCTION_ROBOTS } from "./robots";

/**
 * The admin's robots.txt settings (Settings → Search & SEO → Robots.txt & AI crawlers, D-124): the AI crawler policy
 * per purpose and per crawler, and extra robots.txt rules. One `setting` row, `robots`; without it (or with empty
 * fields) site.json's `aiCrawlers` and the built-in rules apply, as before.
 *
 * effectiveAiCrawlerPolicy() is THE policy (site.json's default with the admin's choice laid over it): /robots.txt, the
 * technical audit and anything else that states the policy read it here. A save applies on every replica at once
 * (cache-bus "integrations") and queues a Cloudflare purge of /robots.txt (per Settings → System → Cloudflare cache).
 */
const KEY = "robots";

export type RobotsSettings = {
  aiCrawlers: AiCrawlerSetting;
  extraRules: string;
  /** The blocks (blockingKey) the admin confirmed when saving; a new one needs the confirmation again. */
  confirmedBlocking: string[];
};

const EMPTY: RobotsSettings = { aiCrawlers: {}, extraRules: "", confirmedBlocking: [] };

let cached: Promise<RobotsSettings> | null = null;
onInvalidate("integrations", () => {
  cached = null;
});

async function readStored(): Promise<RobotsSettings> {
  cached ??= (async () => {
    const db = await getDb();
    const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, KEY));
    const v = (row?.value as Partial<RobotsSettings> | undefined) ?? {};
    return { aiCrawlers: v.aiCrawlers ?? {}, extraRules: typeof v.extraRules === "string" ? v.extraRules : "", confirmedBlocking: Array.isArray(v.confirmedBlocking) ? v.confirmedBlocking : [] };
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

/** What is saved (the form shows it). Throws when the database cannot be read. */
export async function robotsSettings(): Promise<RobotsSettings> {
  return readStored();
}

/** The settings in effect. Never throws: with the database unavailable, site.json's policy and no extra rules. */
export async function effectiveRobots(): Promise<{ policy: AiCrawlerPolicy; extraRules: string }> {
  const stored = await readStored().catch((err) => {
    log.warn("robots settings unreadable; site.json's AI crawler policy applies", { event: "robots_settings_unreadable", err });
    return EMPTY;
  });
  return { policy: mergeAiCrawlerPolicy(aiCrawlerPolicy(), stored.aiCrawlers), extraRules: stored.extraRules };
}

/** The effective AI crawler policy: site.json's `aiCrawlers` with the admin's setting laid over it. */
export async function effectiveAiCrawlerPolicy(): Promise<AiCrawlerPolicy> {
  return (await effectiveRobots()).policy;
}

/**
 * What /robots.txt serves. Off production nothing is read: the file is always NON_PRODUCTION_ROBOTS there. With
 * Content-Signal lines on (Settings → Search & SEO → Content for AI agents, D-125) they are written from the same policy.
 */
export async function servedRobotsTxt(indexable: boolean): Promise<string> {
  if (!indexable) return NON_PRODUCTION_ROBOTS;
  const { contentSignals } = await effectiveAgentContent();
  return buildRobotsTxt({ indexable, origin: siteUrl(), ...(await effectiveRobots()), contentSignals });
}

export type RobotsSettingsInput = { search: string; training: string; overrides: Record<string, string>; extraRules: string; confirmBlocking: boolean };

const choice = (v: string, label: string, issues: string[]): AiCrawlerDecision | "" => {
  if (v === "" || v === "allow" || v === "block") return v;
  issues.push(`${label}: choose Allow, Block or the default.`);
  return "";
};

/**
 * Save the settings (admins only). Refuses extra rules with errors (each names its line), and rules that block the
 * whole site or a sitemap (checkRobotsSettings) unless `confirmBlocking` is set or that block was confirmed before.
 */
export async function saveRobotsSettings(actor: Actor, input: RobotsSettingsInput): Promise<RobotsSettings> {
  if (actor.role !== "admin") throw new PostError("Only admins can change robots.txt.", 403);
  const issues: string[] = [];
  const aiCrawlers: AiCrawlerSetting = { search: choice(input.search, "Answer engines", issues), training: choice(input.training, "Model training", issues), overrides: {} };
  for (const [token, v] of Object.entries(input.overrides)) {
    const c = AI_CRAWLERS.find((x) => x.token === token);
    if (!c) {
      issues.push(`${token}: not a known AI crawler.`);
      continue;
    }
    const d = choice(v, c.token, issues);
    if (d) aiCrawlers.overrides![c.token] = d;
  }
  if (issues.length) throw new PostError("Some values are not valid.", 400, issues);

  // Line numbers refer to the field as typed; it is stored without trailing spaces and blank edges.
  const typed = input.extraRules.replace(/\r\n?/g, "\n");
  const policy = mergeAiCrawlerPolicy(aiCrawlerPolicy(), aiCrawlers);
  const check = checkRobotsSettings({ policy, extraRules: typed });
  if (check.errors.length) throw new PostError("The extra robots.txt rules have errors.", 400, check.errors.map((e) => e.message));
  const before = await readStored();
  const unconfirmed = check.blocking.filter((b) => !before.confirmedBlocking.includes(blockingKey(b)));
  if (unconfirmed.length && !input.confirmBlocking) {
    throw new PostError("These rules keep search engines away from the whole site or a sitemap. Tick the confirmation to save them anyway.", 400, unconfirmed.map(blockingMessage));
  }

  const next: RobotsSettings = {
    aiCrawlers,
    extraRules: typed.split("\n").map((l) => l.trimEnd()).join("\n").trim(),
    confirmedBlocking: check.blocking.map(blockingKey),
  };
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: KEY, value: next, updatedBy: actor.id })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: next, updatedBy: actor.id, updatedAt: new Date() } });
  broadcastInvalidate("integrations");
  queueCdnPurge({ paths: ["/robots.txt"] });
  await audit(
    actor,
    "seo.robots",
    "/robots.txt",
    { search: aiCrawlers.search || "default", training: aiCrawlers.training || "default", overrides: aiCrawlers.overrides, extraRuleLines: next.extraRules ? next.extraRules.split("\n").length : 0, blocking: check.blocking.map(blockingMessage) },
    { severity: check.blocking.length ? "warning" : "notice" },
  );
  return next;
}
