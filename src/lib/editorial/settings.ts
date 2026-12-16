import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "../audit";
import { DEFAULT_EDITORIAL_SETTINGS, EDITORIAL_MODES, editorialSettingsSchema, effectiveEditorialSettings, type EditorialMode, type EditorialSettings } from "./policy";

/**
 * Editorial automation settings (D-148; Editorial → Editorial Settings → Publishing → Publishing → Publishing policy and approval (the slots and limits are in Ranking and Scheduling → Publication slots and limits)): one JSON document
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

export { DEFAULT_EDITORIAL_SETTINGS, EDITORIAL_MODES, editorialSettingsSchema, effectiveEditorialSettings, MODE_LABELS, type EditorialMode, POLICY_LABELS, PUBLISHING_POLICIES, type EditorialSettings, type PublishingPolicy } from "./policy";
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
  // The emergency control's mode survives the fallback too (KAN-162): a broken document never lifts a Drain or Stop.
  if (parsed.success) return parsed.data;
  const mode = (EDITORIAL_MODES as readonly unknown[]).includes(merged.mode) ? (merged.mode as EditorialMode) : "normal";
  const modeVersion = Number.isInteger(merged.modeVersion) && (merged.modeVersion as number) >= 0 ? (merged.modeVersion as number) : 0;
  return { ...DEFAULT_EDITORIAL_SETTINGS, paused: merged.paused === true, mode, modeVersion };
}

/** The document as stored: what the settings forms show and save (the emergency control's mode is not applied). */
export async function getStoredEditorialSettings(): Promise<EditorialSettings> {
  const db = await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, EDITORIAL_SETTINGS_KEY));
  return merge(row?.value);
}

/**
 * The settings the automation acts on: the stored document with the emergency control's mode applied (KAN-162, D-395;
 * policy.ts effectiveEditorialSettings). Every automatic step reads this; the settings forms read the stored one.
 */
export async function getEditorialSettings(): Promise<EditorialSettings> {
  return effectiveEditorialSettings(await getStoredEditorialSettings());
}

/**
 * What an admin may save (pause bookkeeping is set by the server). `requireApproval` may be left out: the stored value
 * is kept, so a client that does not know the setting (D-181) never switches it off.
 */
export const editorialSettingsInput = editorialSettingsSchema.omit({ pausedAt: true, pausedBy: true, mode: true, modeVersion: true, modeChangedAt: true, modeChangedBy: true, modeReason: true }).extend({ requireApproval: z.boolean().optional() });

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

type SettingsActor = { id: string | null; label: string };
type SettingsAudit = (before: EditorialSettings, after: EditorialSettings) => { action: string; detail: Record<string, unknown> }[];

/** KAN-184 (D-383, G-EV-4): a pause or resume is logged when the state changes, with its reason. */
const pauseEntries: SettingsAudit = (before, after) => (before.paused === after.paused ? [] : [{ action: after.paused ? "editorial.pause" : "editorial.resume", detail: { reason: after.pauseReason || null } }]);

/**
 * Read, change and write the document under one lock (G-CFG-8): two saves at the same moment (a settings save and
 * the calendar's Pause button) used to read the same document and the later write dropped the other's change. The
 * advisory lock serialises them even while the row does not exist yet. KAN-184 (D-383, G-EV-4): the security-log
 * entries are written in the same transaction, so a change is never saved without its audit entry (and an audit
 * entry never describes a change that did not happen).
 */
async function update(change: (before: EditorialSettings) => EditorialSettings, actor: SettingsActor, entries: SettingsAudit) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`setting:${EDITORIAL_SETTINGS_KEY}`}, 0))`);
    const [row] = await tx.select().from(schema.setting).where(eq(schema.setting.key, EDITORIAL_SETTINGS_KEY));
    const before = merge(row?.value);
    const after = change(before);
    await tx
      .insert(schema.setting)
      .values({ key: EDITORIAL_SETTINGS_KEY, value: after, updatedBy: actor.id })
      .onConflictDoUpdate({ target: schema.setting.key, set: { value: after, updatedBy: actor.id, updatedAt: new Date() } });
    for (const e of entries(before, after)) await audit(actor, e.action, EDITORIAL_SETTINGS_KEY, e.detail, { db: tx });
    return { before, after };
  });
}

/** Validate and save the whole document, with its audit entries (before/after, and a pause or resume). */
export async function saveEditorialSettings(raw: unknown, actor: SettingsActor, now = new Date()) {
  const parsed = editorialSettingsInput.safeParse(raw ?? {});
  if (!parsed.success) throw new EditorialSettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const input = parsed.data;
  return update(
    (before) => {
      const pauseChanged = input.paused !== before.paused;
      return {
        ...input,
        requireApproval: input.requireApproval ?? before.requireApproval,
        times: [...new Set(input.times)].sort(),
        pausedAt: input.paused ? (pauseChanged ? now.toISOString() : before.pausedAt) : null,
        pausedBy: input.paused ? (pauseChanged ? actor.label : before.pausedBy) : null,
        pauseReason: input.paused ? input.pauseReason : "",
        // The emergency control's mode is changed only by setMode (KAN-162): a settings save keeps it as it is.
        mode: before.mode,
        modeVersion: before.modeVersion,
        modeChangedAt: before.modeChangedAt,
        modeChangedBy: before.modeChangedBy,
        modeReason: before.modeReason,
      };
    },
    actor,
    (before, after) => [{ action: "editorial.settings.update", detail: { before, after } }, ...pauseEntries(before, after)],
  );
}

/** The emergency pause on its own (the calendar's Pause / Resume button), with its audit entry. */
export async function setPaused(paused: boolean, reason: string, actor: SettingsActor, now = new Date()) {
  return update(
    (before) => ({
      ...before,
      paused,
      pauseReason: paused ? reason.trim().slice(0, 300) : "",
      pausedAt: paused ? (before.paused ? before.pausedAt : now.toISOString()) : null,
      pausedBy: paused ? (before.paused ? before.pausedBy : actor.label) : null,
    }),
    actor,
    pauseEntries,
  );
}

/** A mode change whose expected version is no longer the stored one: someone changed it first (409 with the current mode). */
export class EditorialModeConflict extends Error {
  readonly status = 409;
  readonly issues: string[];
  constructor(readonly current: { mode: EditorialMode; version: number; changedBy: string | null; changedAt: string | null }) {
    super(`The emergency control was changed by ${current.changedBy ?? "someone else"} while you were looking (it is now ${current.mode}). Look again and choose once more.`);
    this.issues = [`current mode: ${current.mode}, version ${current.version}`];
  }
}

/**
 * KAN-162 (D-395): set the emergency control's mode, compare-and-set on `expectedVersion` under the settings lock, with
 * its audit entry (editorial.mode) in the same transaction. Two admins choosing at once: the first wins, the second
 * gets EditorialModeConflict and nothing is written for them. Choosing the mode that is already set changes nothing
 * and writes no audit entry.
 */
export async function setMode(mode: EditorialMode, expectedVersion: number, reason: string, actor: SettingsActor, now = new Date()) {
  let changed = false;
  const result = await update(
    (before) => {
      // Thrown inside the transaction: it rolls back and nothing is written for the loser.
      if (before.modeVersion !== expectedVersion) throw new EditorialModeConflict({ mode: before.mode, version: before.modeVersion, changedBy: before.modeChangedBy, changedAt: before.modeChangedAt });
      if (before.mode === mode) return before;
      changed = true;
      return { ...before, mode, modeVersion: before.modeVersion + 1, modeChangedAt: now.toISOString(), modeChangedBy: actor.label, modeReason: mode === "normal" ? "" : reason.trim().slice(0, 300) };
    },
    actor,
    (before, after) => (before.mode === after.mode ? [] : [{ action: "editorial.mode", detail: { from: before.mode, to: after.mode, reason: after.modeReason || null, version: after.modeVersion } }]),
  );
  return { ...result, changed };
}
