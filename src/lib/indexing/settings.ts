import { eq } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { audit } from "../audit";
import { PostError } from "../posts";

/**
 * KAN-221 (D-426): the admin's switches for indexing protection, stored in the `setting` table (key
 * "indexing_protection"). Both default to today's behaviour:
 * - `paused` (default false): stops every send of the approval queue; requests and approvals are still recorded.
 * - `routeAutoSubmissions` (default false): when on, the IndexNow submissions that publishing and editing queue by
 *   themselves today go to the approval queue instead, and the Search Console sitemap resubmission is held. Off keeps
 *   today's automatic submission, which the ticket's "require approval for external submission" leaves to the owner.
 */
export const SETTING_KEY = "indexing_protection";
export type ProtectionSettings = { paused: boolean; routeAutoSubmissions: boolean };
export const PROTECTION_DEFAULTS: ProtectionSettings = { paused: false, routeAutoSubmissions: false };

export async function getProtectionSettings(db?: Db): Promise<ProtectionSettings> {
  try {
    const d = db ?? (await getDb());
    const [row] = await d.select({ value: schema.setting.value }).from(schema.setting).where(eq(schema.setting.key, SETTING_KEY));
    const v = (row?.value ?? {}) as Partial<ProtectionSettings>;
    return { paused: v.paused === true, routeAutoSubmissions: v.routeAutoSubmissions === true };
  } catch {
    return { ...PROTECTION_DEFAULTS };
  }
}

export async function saveProtectionSettings(actor: { id: string; role: string; label: string }, patch: Partial<ProtectionSettings>, db?: Db): Promise<ProtectionSettings> {
  if (actor.role !== "admin") throw new PostError("Only admins can change indexing protection.", 403);
  const d = db ?? (await getDb());
  const before = await getProtectionSettings(d);
  const next: ProtectionSettings = {
    paused: typeof patch.paused === "boolean" ? patch.paused : before.paused,
    routeAutoSubmissions: typeof patch.routeAutoSubmissions === "boolean" ? patch.routeAutoSubmissions : before.routeAutoSubmissions,
  };
  await d
    .insert(schema.setting)
    .values({ key: SETTING_KEY, value: next, updatedBy: actor.id })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: next, updatedBy: actor.id, updatedAt: new Date() } });
  await audit(actor, "seo.indexing.settings", undefined, { before, after: next }, { severity: next.paused !== before.paused || next.routeAutoSubmissions !== before.routeAutoSubmissions ? "warning" : "info" });
  return next;
}
