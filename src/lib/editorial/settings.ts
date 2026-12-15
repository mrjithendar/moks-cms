import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import { DEFAULT_EDITORIAL_SETTINGS, editorialSettingsSchema, type EditorialSettings } from "./policy";

/**
 * Editorial automation settings (D-148; Editorial → Editorial Settings → Publishing → Publishing policy and approval (the slots and limits are in Ranking and Scheduling → Publication slots and limits)): one JSON document
 * in the `setting` table (key "editorial_automation"), read from the database on every call (two replicas).
 *
 * - `policy`: what happens to a calendar item once its draft and images pass validation. null (never chosen) behaves
 *   like "drafts": nothing is scheduled or published by itself until an admin chooses.
 *     auto      schedule it in the next free slot and publish it then (AI publishes: the admin's explicit choice);
 *     approval  propose a slot; it is scheduled only when a person presses Schedule;
 *     drafts    stop at a validated draft.
 * - `paused`: the emergency stop. While on, nothing is scheduled automatically and posts that automation scheduled
 *   are not published when their time comes (they stay scheduled and go out once resumed, after a fresh check).
 *   Posts a person scheduled keep their time.
 * - limits / times / preparation: the owner's numbers. Every one starts empty, and empty means no limit.
 */
export const EDITORIAL_SETTINGS_KEY = "editorial_automation";

export { DEFAULT_EDITORIAL_SETTINGS, editorialSettingsSchema, POLICY_LABELS, PUBLISHING_POLICIES, type EditorialSettings, type PublishingPolicy } from "./policy";
function merge(raw: unknown): EditorialSettings {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<EditorialSettings>;
  const merged = {
    ...DEFAULT_EDITORIAL_SETTINGS,
    ...v,
    limits: { ...DEFAULT_EDITORIAL_SETTINGS.limits, ...(v.limits ?? {}) },
    preparation: { ...DEFAULT_EDITORIAL_SETTINGS.preparation, ...(v.preparation ?? {}) },
  };
  const parsed = editorialSettingsSchema.safeParse(merged);
  // A stored document that no longer validates (hand edit, older shape) falls back field by field to "off": never to
  // a policy that publishes.
  return parsed.success ? parsed.data : { ...DEFAULT_EDITORIAL_SETTINGS, paused: merged.paused === true };
}

export async function getEditorialSettings(): Promise<EditorialSettings> {
  const db = await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, EDITORIAL_SETTINGS_KEY));
  return merge(row?.value);
}

/**
 * What an admin may save (pause bookkeeping is set by the server). `requireApproval` may be left out: the stored value
 * is kept, so a client that does not know the setting (D-181) never switches it off.
 */
export const editorialSettingsInput = editorialSettingsSchema.omit({ pausedAt: true, pausedBy: true }).extend({ requireApproval: z.boolean().optional() });

/** A document that does not validate: 400 with readable issues (seoRoute passes `status` and `issues` on). */
export class EditorialSettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

async function write(value: EditorialSettings, actorId: string | null) {
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: EDITORIAL_SETTINGS_KEY, value, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
}

/** Validate and save the whole document; returns before/after for the audit entry. */
export async function saveEditorialSettings(raw: unknown, actor: { id: string | null; label: string }, now = new Date()) {
  const parsed = editorialSettingsInput.safeParse(raw ?? {});
  if (!parsed.success) throw new EditorialSettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const input = parsed.data;
  const before = await getEditorialSettings();
  const pauseChanged = input.paused !== before.paused;
  const after: EditorialSettings = {
    ...input,
    requireApproval: input.requireApproval ?? before.requireApproval,
    times: [...new Set(input.times)].sort(),
    pausedAt: input.paused ? (pauseChanged ? now.toISOString() : before.pausedAt) : null,
    pausedBy: input.paused ? (pauseChanged ? actor.label : before.pausedBy) : null,
    pauseReason: input.paused ? input.pauseReason : "",
  };
  await write(after, actor.id);
  return { before, after };
}

/** The emergency pause on its own (the calendar's Pause / Resume button). */
export async function setPaused(paused: boolean, reason: string, actor: { id: string | null; label: string }, now = new Date()) {
  const before = await getEditorialSettings();
  const after: EditorialSettings = {
    ...before,
    paused,
    pauseReason: paused ? reason.trim().slice(0, 300) : "",
    pausedAt: paused ? (before.paused ? before.pausedAt : now.toISOString()) : null,
    pausedBy: paused ? (before.paused ? before.pausedBy : actor.label) : null,
  };
  await write(after, actor.id);
  return { before, after };
}

/** Whether the `setting` table holds a saved document (a never-saved one shows the "choose a policy" notice). */
export async function editorialSettingsSaved(): Promise<boolean> {
  const db = await getDb();
  return rowsOf(await db.execute(sql`select 1 from setting where key = ${EDITORIAL_SETTINGS_KEY}`)).length > 0;
}
