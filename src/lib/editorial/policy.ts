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
  limits: { perDay: null, perWeek: null, minGapMinutes: null },
  times: [],
  preparation: { leadHours: null },
};

