import { desc, inArray, like, or } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { ContentSettingsGroup } from "../content-settings";
import { log } from "../log";
import { getDiscoverySettings } from "./discovery";
import { getImagesSettings } from "./images";
import { POLICY_LABELS } from "./policy";
import { getQualitySettings } from "./quality/settings";
import { ALL_VALID_TOPICS } from "./ranking-policy";
import { getRankingSettings } from "./ranking";
import { getResearchSettings } from "./research";
import { getStoredEditorialSettings } from "./settings";
import { getStuckSettings } from "./stuck-alerts";
import { getValidationSettings } from "./validation";

/**
 * Editorial → Settings (D-211): one line per collapsed panel with what its section is set to now, so an area can be
 * read without opening every panel. Read from the same stored documents the forms save; a section without a line here
 * shows its description instead. Never throws: a summary that cannot be read is left out.
 */

const set = (n: number | null | undefined, unit: string, none: string) => (n === null || n === undefined ? none : `${n.toLocaleString("en-GB")} ${unit}`);
const onOff = (b: boolean) => (b ? "on" : "off");

const SUMMARIES: Record<string, () => Promise<string>> = {
  "editorial-publishing": async () => {
    const s = await getStoredEditorialSettings();
    return [
      `Policy: ${s.policy ? POLICY_LABELS[s.policy] : "not chosen (drafts only)"}`,
      `approval ${s.requireApproval ? "required" : "not required"}`,
      s.paused ? "PAUSED" : "running",
      s.mode !== "normal" ? `emergency control: ${s.mode}` : "",
      `${s.times.length ? s.times.length : "any"} publishing time${s.times.length === 1 ? "" : "s"}`,
      s.limits.perDay ? `at most ${s.limits.perDay} a day` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  },
  "stuck-alerts": async () => {
    const s = await getStuckSettings();
    return `${s.afterHours === null ? "Stuck list off: no threshold set" : `Stuck after ${s.afterHours} h · email ${onOff(s.email)}`} · failure email ${onOff(s.failedEmail)}`;
  },
  "research-checks": async () => {
    const s = await getResearchSettings();
    return `Minimum sources: ${set(s.minSources, "", "none").trim()} (news ${set(s.minSourcesNews, "", "at least 1").trim()}) · researcher limit ${s.researcherMaxTokens.toLocaleString("en-GB")} tokens · web search ${onOff(s.webSearch)} · source credibility at least ${s.minCredibility}`;
  },
  "topic-ranking": async () => {
    const s = await getRankingSettings();
    const per = s.selection.maxPerRun === ALL_VALID_TOPICS ? "every valid topic" : `at most ${s.selection.maxPerRun ?? 5}`;
    return `Scheduled per run: ${per} · categories: ${s.categories.allowed.length ? s.categories.allowed.length : "any"}`;
  },
  "topic-validation": async () => {
    const s = await getValidationSettings();
    return `Search Console rule ${onOff(s.enabled)} · minimum impressions ${set(s.demand.minImpressions, "", "none").trim()} · minimum search volume ${set(s.demand.minSearchVolume, "", "none").trim()}`;
  },
  "topic-discovery": async () => {
    const s = await getDiscoverySettings();
    return [`Discovery ${onOff(s.enabled)}`, `X: ${s.x.woeids.length} place${s.x.woeids.length === 1 ? "" : "s"}, ${s.x.queries.length} search${s.x.queries.length === 1 ? "" : "es"}`, `content sources ${onOff(s.news.enabled)}`, `DataForSEO seeds ${s.dataforseo.seeds.length}`].join(" · ");
  },
  "draft-images": async () => {
    const s = await getImagesSettings();
    return `Article images: ${s.articleImages ?? "none"} · infographics: ${s.infographics ?? "none"} · site visual style ${s.styleProfile ? "set" : "none"}`;
  },
  "quality-review": async () => {
    const s = await getQualitySettings();
    const o = s.originality;
    return `Quality gate ${onOff(s.enabled)}${s.duplicateSimilarity === null ? "" : ` · duplicate limit ${Math.round(s.duplicateSimilarity * 100)}%`}${o?.minScore ? ` · originality ≥ ${o.minScore}` : ""}`;
  },
};

/** The summary line of each of these sections that has one. */
export async function sectionSummaries(ids: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    ids.map(async (id) => {
      const f = SUMMARIES[id];
      if (!f) return;
      try {
        out[id] = await f();
      } catch (err) {
        log.warn("settings summary failed", { id, err });
      }
    }),
  );
  return out;
}

export type LastChange = { actor: string; at: string };

/** The latest audit-logged save of an area's settings (ContentSettingsGroup.audit), or null when none is recorded. */
export async function lastChangeOf(area: Pick<ContentSettingsGroup, "audit">): Promise<LastChange | null> {
  const { targets, actions = [] } = area.audit;
  if (targets.length === 0 && actions.length === 0) return null;
  try {
    const db = await getDb();
    const where = or(...(targets.length ? [inArray(schema.auditLog.target, [...targets])] : []), ...actions.map((a) => like(schema.auditLog.action, `${a}%`)));
    const [row] = await db.select({ actor: schema.auditLog.actor, at: schema.auditLog.createdAt }).from(schema.auditLog).where(where).orderBy(desc(schema.auditLog.createdAt)).limit(1);
    if (!row) return null;
    return { actor: row.actor, at: row.at instanceof Date ? row.at.toISOString() : String(row.at) };
  } catch (err) {
    log.warn("settings last change failed", { err });
    return null;
  }
}
