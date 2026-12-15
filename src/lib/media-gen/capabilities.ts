import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "../audit";
import { broadcastInvalidate, onInvalidate } from "../cache-bus";
import { log } from "../log";
import type { Actor } from "../posts";
import { PostError } from "../posts";
import { storageReady } from "../storage";
import { aspectLabel, mergePresets, PRESET_FIELDS, PRESET_ID, PRESET_LIMITS, PURPOSES, type MediaKind, type Preset, type Purpose, type StoredPresets } from "./catalog";
import { aliasInfo, mediaGateway, MediaGenError, type AliasInfo, type MediaGateway } from "./litellm";

/**
 * What image and video generation can do here, read from LiteLLM (D-112): which controls the workspace and the
 * dialogs show. Only options the alias's model takes are shown.
 *
 * Every image model behind LiteLLM's image API takes a prompt, a count and a size (LiteLLM maps the size to the
 * provider's aspect ratio). Anything more is provider-specific, so the CMS does not guess it from the model's name: an
 * admin declares it in LiteLLM, in the alias's model info (Models + Endpoints → the model → Model Info), as
 * `media_controls`, for example
 *
 *   { "media_controls": { "sizes": ["1024x1024", "1536x1024", "1024x1536"], "quality": ["low", "medium", "high"],
 *                         "background": true, "output_format": ["png", "webp"], "max_n": 4 } }
 *
 * - sizes: the sizes offered (default: 1024x1024, 1536x1024, 1024x1536, which every LiteLLM image provider maps; for a
 *   Gemini model, Gemini's own sizes, 16:9 1376x768 first: see GEMINI_IMAGE_SIZES);
 * - quality / output_format: the values offered (not shown when absent);
 * - background: true offers a transparent background (sent as background=transparent);
 * - max_n: images per request (default 4); more are asked for in further requests;
 * - edits: true or false overrides LiteLLM's own `supported_endpoints` (/v1/images/edits) for reference images;
 * - videos: sizes (default 1280x720, 720x1280), seconds (not shown when absent), reference (image-to-video; default:
 *   when LiteLLM lists "image" among the model's supported_modalities).
 * Everything here is read with this site's key, so it is what this site may use. Never a key in the answer.
 */

type Env = Record<string, string | undefined>;

// --- limits (Editorial → Editorial Settings → Writing → Images → Image & video generation; runtime settings group "media-generation") --------

export type MediaLimits = {
  imagesPerUserHourly: number;
  imagesDaily: number;
  videosPerUserHourly: number;
  videosDaily: number;
  /** Jobs one person may have waiting or running at once. */
  perUserConcurrent: number;
  /** Jobs waiting or running across the site at once; null = no limit. */
  siteConcurrent: number | null;
  /** Generation attempts per job when the reviewer turns every image down (1 = no second attempt). */
  maxAttempts: number;
  imageTimeoutMs: number;
  videoTimeoutMs: number;
  /**
   * D-192: an image or infographic job with no sign of progress (heartbeat, or its last change when it has none) for
   * this long is stalled: started again once, then failed with error code "stalled". null (the default): off, and the
   * watchdog's fixed rule applies as before (a runner silent for 10 minutes is restarted, up to 3 times).
   */
  stallTimeoutMs: number | null;
};

/** The range of "Fail a stuck image job after" (MEDIA_JOB_STALL_TIMEOUT_MS): 5 minutes to 24 hours. */
export const STALL_TIMEOUT_MIN_MS = 5 * 60_000;
export const STALL_TIMEOUT_MAX_MS = 24 * 60 * 60_000;

const num = (env: Env, names: string[], d: number, min: number, max: number) => {
  for (const n of names) {
    const raw = env[n]?.trim();
    if (raw) {
      const v = Math.floor(Number(raw));
      if (Number.isFinite(v)) return Math.min(Math.max(v, min), max);
    }
  }
  return d;
};

/** MEDIA_JOB_STALL_TIMEOUT_MS: empty or not a number → null (off); otherwise kept within 5 minutes and 24 hours. */
export function stallTimeout(raw: string | undefined): number | null {
  const v = raw?.trim() ? Math.floor(Number(raw)) : NaN;
  if (!Number.isFinite(v) || v <= 0) return null;
  return Math.min(Math.max(v, STALL_TIMEOUT_MIN_MS), STALL_TIMEOUT_MAX_MS);
}

/**
 * The GEMINI_* names (before D-112) still apply when the new one is unset, so a deployment that sets them keeps its
 * values until its manifest is updated; migration 0047 moved the values saved in the admin.
 */
export function mediaLimits(env: Env = process.env): MediaLimits {
  const site = env.MEDIA_JOB_SITE_CONCURRENCY?.trim();
  return {
    imagesPerUserHourly: num(env, ["MEDIA_IMAGE_USER_HOURLY_LIMIT", "GEMINI_IMAGE_USER_HOURLY_LIMIT"], 10, 0, 1_000),
    imagesDaily: num(env, ["MEDIA_IMAGE_DAILY_LIMIT", "GEMINI_IMAGE_DAILY_LIMIT"], 50, 0, 10_000),
    videosPerUserHourly: num(env, ["MEDIA_VIDEO_USER_HOURLY_LIMIT", "GEMINI_VIDEO_USER_HOURLY_LIMIT"], 3, 0, 100),
    videosDaily: num(env, ["MEDIA_VIDEO_DAILY_LIMIT", "GEMINI_VIDEO_DAILY_LIMIT"], 10, 0, 1_000),
    perUserConcurrent: num(env, ["MEDIA_JOB_USER_CONCURRENCY", "GEMINI_IMAGE_USER_CONCURRENCY"], 1, 1, 10),
    siteConcurrent: site && Number.isFinite(Number(site)) && Number(site) >= 1 ? Math.min(Math.floor(Number(site)), 100) : null,
    maxAttempts: num(env, ["MEDIA_IMAGE_MAX_ATTEMPTS"], 1, 1, 5),
    imageTimeoutMs: num(env, ["MEDIA_IMAGE_TIMEOUT_MS", "GEMINI_IMAGE_TIMEOUT_MS"], 90_000, 5_000, 280_000),
    videoTimeoutMs: num(env, ["MEDIA_VIDEO_TIMEOUT_MS", "GEMINI_VIDEO_TIMEOUT_MS"], 600_000, 60_000, 1_800_000),
    stallTimeoutMs: stallTimeout(env.MEDIA_JOB_STALL_TIMEOUT_MS),
  };
}

// --- presets (setting media_gen_presets) --------------------------------------------------------------------------

const PRESETS_KEY = "media_gen_presets";
let presetsCache: Promise<Preset[]> | null = null;
onInvalidate("settings", () => {
  presetsCache = null;
});

export async function presets(): Promise<Preset[]> {
  presetsCache ??= (async () => {
    const db = await getDb();
    const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, PRESETS_KEY));
    return mergePresets(row?.value as StoredPresets | undefined);
  })().catch((e) => {
    presetsCache = null;
    log.warn("image presets unavailable; using the built-in ones", { err: e });
    return mergePresets(null);
  });
  return presetsCache;
}

const presetInput = z.object({
  id: z.string().regex(PRESET_ID, "A preset id is 2–40 lower-case letters, digits and hyphens."),
  ...Object.fromEntries(PRESET_FIELDS.map((f) => [f, z.string().max(PRESET_LIMITS[f]).optional()])),
  enabled: z.boolean().optional(),
});

/** Save the admin's presets (the whole list as the form shows it; only what differs from the code is stored). */
export async function savePresets(actor: Actor, raw: unknown): Promise<Preset[]> {
  if (actor.role !== "admin") throw new PostError("Only admins can change the image presets.", 403);
  const parsed = z.array(presetInput).max(60).safeParse(raw);
  if (!parsed.success) throw new PostError("Check the presets.", 400, parsed.error.issues.map((i) => i.message));
  const builtin = new Map(mergePresets(null).map((p) => [p.id, p]));
  const stored: StoredPresets["presets"] = [];
  const seen = new Set<string>();
  for (const p of parsed.data as (Partial<Preset> & { id: string })[]) {
    if (seen.has(p.id)) throw new PostError(`Two presets have the id ${p.id}.`, 400);
    seen.add(p.id);
    const base = builtin.get(p.id);
    if (!base && !p.label?.trim()) throw new PostError(`The preset ${p.id} needs a name.`, 400);
    const diff: Partial<Preset> & { id: string } = { id: p.id };
    for (const f of PRESET_FIELDS) {
      const v = p[f]?.trim();
      if (v !== undefined && (!base || v !== base[f])) diff[f] = v;
    }
    if (p.enabled !== undefined && (!base || p.enabled !== base.enabled)) diff.enabled = p.enabled;
    if (Object.keys(diff).length > 1 || !base) stored.push(diff);
  }
  const db = await getDb();
  const value = { presets: stored };
  await db
    .insert(schema.setting)
    .values({ key: PRESETS_KEY, value, updatedBy: actor.id })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value, updatedBy: actor.id, updatedAt: new Date() } });
  presetsCache = null;
  broadcastInvalidate("settings");
  await audit(actor, "media.presets", undefined, { stored: stored.length });
  return mergePresets(value);
}

// --- LiteLLM's model info, cached per process ------------------------------------------------------------------------

const INFO_TTL_MS = 60_000;
let infoCache: { at: number; key: string; value: Promise<AliasInfo[]> } | null = null;

async function cachedInfo(gw: MediaGateway, fetchImpl?: typeof fetch): Promise<AliasInfo[]> {
  const key = `${gw.baseUrl}|${gw.imageModel}|${gw.videoModel}`;
  if (!fetchImpl && infoCache && infoCache.key === key && Date.now() - infoCache.at < INFO_TTL_MS) return infoCache.value;
  const value = aliasInfo(gw, 8_000, fetchImpl);
  if (!fetchImpl) {
    infoCache = { at: Date.now(), key, value };
    value.catch(() => {
      if (infoCache?.value === value) infoCache = null;
    });
  }
  return value;
}

export function clearCapabilitiesCache() {
  infoCache = null;
}

// --- capabilities ------------------------------------------------------------------------------------------------------

export type ImageControls = {
  sizes: string[];
  aspects: { size: string; label: string }[];
  maxCount: number;
  perRequest: number;
  quality: string[];
  outputFormat: string[];
  background: boolean;
  reference: boolean;
};
export type VideoControls = { sizes: string[]; aspects: { size: string; label: string }[]; seconds: string[]; reference: boolean };

export type KindCapabilities<C> = {
  enabled: boolean;
  reason?: string;
  /** The LiteLLM alias asked for, and what LiteLLM says is behind it (for admins; never used to decide anything). */
  alias: string | null;
  model: string | null;
  controls: C | null;
};

export type MediaCapabilities = {
  image: KindCapabilities<ImageControls>;
  video: KindCapabilities<VideoControls>;
  purposes: Purpose[];
  presets: Preset[];
  limits: MediaLimits;
  /** Where LiteLLM's Admin UI is (links only). */
  litellmUi: string | null;
};

const MAX_COUNT = 4;
const DEFAULT_IMAGE_SIZES = ["1024x1024", "1536x1024", "1024x1536"];
/**
 * Gemini's own 1K sizes (Google's image generation docs), each of which LiteLLM maps to an exact aspect ratio
 * (litellm/llms/gemini/common_utils.py GEMINI_IMAGE_SIZE_TO_ASPECT_RATIO). Offered when LiteLLM says the alias is a
 * Gemini model and the admin declared no sizes, the same rule LiteLLM uses (is_gemini_image_model: "gemini" in the
 * model). The covers of 2026-11 were 16:9 at 1376×768; the generic 1536x1024 is drawn at 3:2 and cropped on 16:9 cards.
 */
const GEMINI_IMAGE_SIZES = ["1376x768", "1024x1024", "768x1376", "1264x848", "848x1264"];
const DEFAULT_VIDEO_SIZES = ["1280x720", "720x1280"];
const SIZE = /^(auto|\d{2,5}x\d{2,5})$/;
const WORD = /^[a-z0-9][a-z0-9_.-]{0,30}$/i;

const list = (v: unknown, re: RegExp, max = 12): string[] => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter((x) => re.test(x)))].slice(0, max) : []);

export function imageControls(info: AliasInfo): ImageControls {
  const c = info.controls ?? {};
  const sizes = list(c.sizes, SIZE);
  const offered = sizes.length ? sizes : /gemini/i.test(info.model ?? "") ? GEMINI_IMAGE_SIZES : DEFAULT_IMAGE_SIZES;
  const perRequest = Number.isInteger(c.max_n) && Number(c.max_n) >= 1 ? Math.min(Number(c.max_n), MAX_COUNT) : MAX_COUNT;
  return {
    sizes: offered,
    aspects: offered.map((s) => ({ size: s, label: aspectLabel(s) })),
    maxCount: MAX_COUNT,
    perRequest,
    quality: list(c.quality, WORD),
    outputFormat: list(c.output_format, /^(png|jpeg|jpg|webp)$/),
    background: c.background === true,
    reference: typeof c.edits === "boolean" ? c.edits : info.supportedEndpoints.some((e) => e.endsWith("/images/edits")),
  };
}

export function videoControls(info: AliasInfo): VideoControls {
  const c = info.controls ?? {};
  const sizes = list(c.sizes, SIZE);
  const offered = sizes.length ? sizes : DEFAULT_VIDEO_SIZES;
  return {
    sizes: offered,
    aspects: offered.map((s) => ({ size: s, label: aspectLabel(s) })),
    seconds: list(c.seconds, /^\d{1,3}$/),
    reference: typeof c.reference === "boolean" ? c.reference : info.supportedModalities.includes("image"),
  };
}

const MODE: Record<MediaKind, string> = { image: "image_generation", video: "video_generation" };

function kindCaps<C>(kind: MediaKind, alias: string, infos: AliasInfo[], make: (i: AliasInfo) => C): KindCapabilities<C> {
  const info = infos.find((i) => i.alias === alias);
  if (!info) {
    return { enabled: false, alias, model: null, controls: null, reason: `LiteLLM has no model “${alias}” for this site's key. An admin adds it in LiteLLM (Models + Endpoints → Add Model, Public Model Name “${alias}”) and allows the key to use it.` };
  }
  if (info.mode && info.mode !== MODE[kind]) {
    return { enabled: false, alias, model: info.model, controls: null, reason: `The LiteLLM model “${alias}” is a ${info.mode.replace(/_/g, " ")} model, not ${MODE[kind].replace(/_/g, " ")}. Point the alias at a ${kind} model in LiteLLM.` };
  }
  return { enabled: true, alias, model: info.model, controls: make(info) };
}

export async function mediaCapabilities(opts: { env?: Env; fetchImpl?: typeof fetch; storage?: boolean } = {}): Promise<MediaCapabilities> {
  const env = opts.env ?? (await (await import("../runtime-settings")).effectiveEnv());
  const [list, storage] = await Promise.all([presets(), opts.storage ?? storageReady()]);
  const base = { purposes: PURPOSES, presets: list.filter((p) => p.enabled), limits: mediaLimits(env), litellmUi: env.LITELLM_UI_URL?.trim() || null };
  const gw = mediaGateway(env);
  const off = (reason: string) => ({ enabled: false, reason, alias: null, model: null, controls: null });
  if (!gw) {
    const reason = new MediaGenError("not_configured", 503).message;
    return { ...base, image: off(reason), video: off(reason) };
  }
  if (!storage) {
    const reason = "Configure media storage (Cloudflare R2) first: generated images and videos are kept in the media library.";
    return { ...base, image: { ...off(reason), alias: gw.imageModel }, video: { ...off(reason), alias: gw.videoModel } };
  }
  let infos: AliasInfo[];
  try {
    infos = await cachedInfo(gw, opts.fetchImpl);
  } catch (e) {
    const err = e instanceof MediaGenError ? e : new MediaGenError("unavailable", 503);
    log.warn("LiteLLM model info unavailable", { code: err.code, detail: err.detail });
    return { ...base, image: { ...off(`LiteLLM could not be asked which models this site may use: ${err.message}`), alias: gw.imageModel }, video: { ...off(`LiteLLM could not be asked: ${err.message}`), alias: gw.videoModel } };
  }
  return { ...base, image: kindCaps("image", gw.imageModel, infos, imageControls), video: kindCaps("video", gw.videoModel, infos, videoControls) };
}
