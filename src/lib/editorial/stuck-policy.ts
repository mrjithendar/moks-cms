import { z } from "zod";

/**
 * Stuck-item alerts (D-192), with no server dependencies so the settings form can use them. Editorial →
 * Settings → Publishing & approval → Stuck items (`setting` key "editorial_stuck_alerts"):
 *
 * - `afterHours`: an item that has sat in a failed step, or in a waiting step (researching and writing, images, checks,
 *   waiting for review or for the policy, a pending publish request, a due post still unpublished), for longer than this
 *   is listed in a banner on the Editorial calendar and its Pipeline, and counted in the automation overview. null (the
 *   default): off, nothing is listed.
 * - `email`: also email the editorial alert recipients (seo-intel/notify.ts sendSeoAlert: the draft digest and report
 *   recipients) once for each item that becomes stuck. Off by default; needs `afterHours` and an email provider.
 * - `failedEmail` (Phase 02, G-OBS-3): email the same recipients as soon as an item enters a failed step (research,
 *   writing, images, validation, publishing after its last attempt), without waiting for `afterHours`. On by default:
 *   a final failure otherwise waits, unseen, for a person to open the calendar. Stored settings without it read as on.
 */
export const STUCK_AFTER_HOURS_MIN = 1;
export const STUCK_AFTER_HOURS_MAX = 720;

export const stuckSettingsSchema = z.object({
  afterHours: z.number().int().min(STUCK_AFTER_HOURS_MIN).max(STUCK_AFTER_HOURS_MAX).nullable(),
  email: z.boolean(),
  failedEmail: z.boolean(),
});
export type StuckSettings = z.infer<typeof stuckSettingsSchema>;

export const DEFAULT_STUCK_SETTINGS: StuckSettings = { afterHours: null, email: false, failedEmail: true };
