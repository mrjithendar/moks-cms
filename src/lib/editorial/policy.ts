import { z } from "zod";

/**
 * The editorial automation settings' shape and wording (D-148), with no server dependencies so the settings form can
 * use them. Stored and read by settings.ts.
 */
export const PUBLISHING_POLICIES = ["auto", "approval", "drafts"] as const;
export type PublishingPolicy = (typeof PUBLISHING_POLICIES)[number];

export const POLICY_LABELS: Record<PublishingPolicy, string> = {
  auto: "Fully automated publishing",
  approval: "Generate and schedule, but require editorial approval",
  drafts: "Generate drafts only",
};

/**
 * KAN-162 (D-395): the editorial emergency control, one mode for the whole automation, set from Editorial → Calendar →
 * Emergency control.
 *   normal         everything runs as configured;
 *   drain          no new flow run starts (the SEO agent refuses kickoffs and holds queued runs); running runs finish;
 *                  automatic publishing, writing and images wait as under a pause with "also stop writing and images";
 *   stop           as drain, and running flow runs are cancelled at their next stage boundary;
 *   approval_only  every post needs a person's approval and a person's Schedule (policy "auto" acts as "approval").
 * Stored in the same document as the other settings (no migration), with a version for compare-and-set.
 */
export const EDITORIAL_MODES = ["normal", "drain", "stop", "approval_only"] as const;
export type EditorialMode = (typeof EDITORIAL_MODES)[number];

export const MODE_LABELS: Record<EditorialMode, string> = {
  normal: "Normal",
  drain: "Drain",
  stop: "Stop",
  approval_only: "Human approval only",
};

export const MODE_HELP: Record<EditorialMode, string> = {
  normal: "Everything runs as configured.",
  drain: "No new run starts. Runs already going finish. Automatic publishing, writing and images wait.",
  stop: "No new run starts, and running runs are cancelled at their next step. Automatic publishing, writing and images wait.",
  approval_only: "Runs go on, but nothing is published without a person's approval and a person pressing Schedule.",
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const optionalInt = (min: number, max: number) => z.union([z.number().int().min(min).max(max), z.null()]);

export const editorialSettingsSchema = z.object({
  policy: z.union([z.enum(PUBLISHING_POLICIES), z.null()]),
  /**
   * Require a person's approval to publish (D-181): a calendar post is scheduled and published only once an admin
   * approved it as it is now (Approve, Schedule, or Approve & publish in the review queue); an edit after the approval
   * asks for a new one. On by default. Off: "Fully automated publishing" schedules and publishes validated posts with
   * no approval, as before D-181 (topic validation and the content checks still apply).
   */
  requireApproval: z.boolean(),
  paused: z.boolean(),
  pauseReason: z.string().trim().max(300),
  pausedAt: z.union([z.string().max(40), z.null()]),
  pausedBy: z.union([z.string().max(200), z.null()]),
  /**
   * D-184: while paused, also stop the work that spends (off by default). No draft starts on its own (preparation time,
   * news topics, content ideas, a date picked for an item) and no image job starts; items wait and are written after
   * Resume. "Generate draft" and the other buttons a person presses still work.
   */
  pauseStopsWork: z.boolean().default(false),
  /** KAN-162 (D-395): the emergency control's mode and its bookkeeping (set only through setMode, never by a settings save). */
  mode: z.enum(EDITORIAL_MODES).default("normal"),
  /** Raised by one on every mode change; a change names the version it saw (compare-and-set). */
  modeVersion: z.number().int().min(0).default(0),
  modeChangedAt: z.union([z.string().max(40), z.null()]).default(null),
  modeChangedBy: z.union([z.string().max(200), z.null()]).default(null),
  modeReason: z.string().trim().max(300).default(""),
  limits: z.object({
    /** Publications on one local day (scheduled + published, people's included). */
    perDay: optionalInt(1, 200),
    /** Publications in one local week, Monday to Sunday. */
    perWeek: optionalInt(1, 1000),
    /** Minutes between two publications. */
    minGapMinutes: optionalInt(1, 10_080),
  }),
  /** Publishing times of day (HH:MM in the site's time zone). Empty: any time. */
  times: z.array(z.string().regex(HHMM, "Use HH:MM (24-hour).")).max(24),
  preparation: z.object({
    /**
     * Start writing a dated item this many hours before its publication time. Empty: as soon as it has a date (time-
     * sensitive news is always written at once).
     */
    leadHours: optionalInt(1, 720),
  }),
});
export type EditorialSettings = z.infer<typeof editorialSettingsSchema>;

/** D-184: paused with "also stop writing and images": no automatic draft or image job starts. */
export const workHalted = (s: Pick<EditorialSettings, "paused" | "pauseStopsWork">): boolean => s.paused && s.pauseStopsWork;

/** What a drafted item whose images wait for Resume says on the calendar (handoff, the tick's image step). */
export const IMAGES_HELD_NOTE = "Images wait: automation is paused with \"also stop writing and images\". They start after Resume.";

/** What an item whose writing waits for Resume says on the calendar (lib/seo-agent/orchestrate.ts deferWriting). */
export const WRITING_DEFERRED_NOTE = "Writing waits: automation is paused with \"also stop writing and images\". It starts after Resume.";

export const DEFAULT_EDITORIAL_SETTINGS: EditorialSettings = {
  policy: null,
  requireApproval: true,
  paused: false,
  pauseReason: "",
  pausedAt: null,
  pausedBy: null,
  pauseStopsWork: false,
  mode: "normal",
  modeVersion: 0,
  modeChangedAt: null,
  modeChangedBy: null,
  modeReason: "",
  limits: { perDay: null, perWeek: null, minGapMinutes: null },
  times: [],
  preparation: { leadHours: null },
};


/**
 * KAN-162 (D-395): the settings the automation acts on under the emergency control's mode. Drain and Stop hold
 * automatic publishing, writing and images like a pause with "also stop writing and images" (the SEO agent itself
 * refuses new runs); Human approval only makes every post wait for a person's approval and Schedule. The stored
 * document is never changed by the mode, so Normal brings back exactly what was configured.
 */
export function effectiveEditorialSettings(s: EditorialSettings): EditorialSettings {
  if (s.mode === "drain" || s.mode === "stop") {
    const why = `Emergency control is set to ${MODE_LABELS[s.mode]}${s.modeReason ? ` (${s.modeReason})` : ""}`;
    return { ...s, paused: true, pauseStopsWork: true, pauseReason: (s.paused && s.pauseReason ? s.pauseReason : why).slice(0, 300) };
  }
  if (s.mode === "approval_only") return { ...s, requireApproval: true, policy: s.policy === "auto" ? "approval" : s.policy };
  return s;
}
