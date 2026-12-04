/**
 * LiteLLM as the image and video backend (D-112). The web app never calls an image or video provider itself: it asks
 * LiteLLM's OpenAI-compatible media endpoints for an alias, and LiteLLM decides which provider and model answer and
 * holds their keys and budgets (its Admin UI, https://jithendar.com/llm/ui).
 *
 *   POST {base}/images/generations  { model, prompt, n, size, quality?, background?, output_format? } → { data: [{ b64_json | url }] }
 *   POST {base}/images/edits        multipart: model, prompt, image (the reference), n, size              → the same
 *   POST {base}/videos              { model, prompt, seconds?, size? } (multipart with input_reference)  → { id, status }
 *   GET  {base}/videos/{id}                                                                               → { id, status, progress, error? }
 *   GET  {base}/videos/{id}/content                                                                       → the MP4
 *   GET  {base}/model/info                                                                                → each alias's model_info
 *
 * Shapes checked against LiteLLM 1.111 with a local proxy (2026-11-28): Gemini, Imagen, Vertex, OpenAI and the other
 * image providers are all returned as `data[].b64_json`; a video id names its provider and deployment, so its status
 * and content need no model. LiteLLM sends x-litellm-response-cost when it knows the price.
 *
 * Configuration, environment only (no model, provider or key of a provider in the CMS):
 * - LITELLM_BASE_URL: LiteLLM's API, …/v1 (shared with the text calls).
 * - LITELLM_MEDIA_API_KEY: this site's virtual key for images and video, so they can have their own budget in
 *   LiteLLM; LITELLM_API_KEY when unset. Never LiteLLM's master key.
 * - LITELLM_MODEL_IMAGE / LITELLM_MODEL_VIDEO: the aliases, `moks-cms-image` and `moks-cms-video` unless set. Both
 *   are added by hand in LiteLLM (Models + Endpoints → Add Model, Public Model Name = the alias).
 * Keys never leave this module's requests: never in a message, a log line, an error or a response to the browser.
 */

import { recordMediaBackend } from "../metrics";

type Env = Record<string, string | undefined>;

export type MediaGateway = {
  /** …/v1 */
  baseUrl: string;
  key: string;
  imageModel: string;
  videoModel: string;
};

export const DEFAULT_IMAGE_ALIAS = "moks-cms-image";
export const DEFAULT_VIDEO_ALIAS = "moks-cms-video";

/** null when LiteLLM is not configured for this site (no base URL or no key). */
export function mediaGateway(env: Env = process.env): MediaGateway | null {
  const baseUrl = (env.LITELLM_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const key = (env.LITELLM_MEDIA_API_KEY ?? "").trim() || (env.LITELLM_API_KEY ?? "").trim();
  if (!baseUrl || !key) return null;
  return {
    baseUrl,
    key,
    imageModel: env.LITELLM_MODEL_IMAGE?.trim() || DEFAULT_IMAGE_ALIAS,
    videoModel: env.LITELLM_MODEL_VIDEO?.trim() || DEFAULT_VIDEO_ALIAS,
  };
}

export type MediaGenErrorCode =
  | "not_configured"
  | "refused"
  | "budget"
  | "quota"
  | "timeout"
  | "cancelled"
  | "unsupported"
  | "auth"
  | "model"
  | "unavailable"
  | "empty"
  | "invalid_image"
  | "invalid_video"
  | "too_large";

const MESSAGES: Record<MediaGenErrorCode, string> = {
  not_configured: "Image and video generation need LiteLLM: set LITELLM_BASE_URL and LITELLM_API_KEY (or LITELLM_MEDIA_API_KEY) for the web app.",
  refused: "The model declined this prompt under its content policy. Rephrase the prompt and try again.",
  budget: "LiteLLM refused the request: the budget of this site's key or team is used up. An admin can raise it in LiteLLM (Teams or Virtual Keys).",
  quota: "The image service's quota or rate limit has been reached. Try again later.",
  timeout: "Generation took too long and was stopped. Try again, or simplify the prompt.",
  cancelled: "Generation cancelled.",
  unsupported: "The model rejected these options. Try another size or option; an admin can say which options the model takes in LiteLLM (model info → media_controls).",
  auth: "LiteLLM rejected this site's key. An admin must check LITELLM_MEDIA_API_KEY / LITELLM_API_KEY and the key's models in LiteLLM.",
  model: "LiteLLM has no such model alias for this site's key. An admin must add it in LiteLLM (Models + Endpoints) and allow the key to use it.",
  unavailable: "The image service is unavailable right now. Try again in a minute.",
  empty: "The model did not return an image. Try rephrasing the prompt.",
  invalid_image: "The model returned data that is not a valid image. Try again.",
  invalid_video: "The model returned data that is not a valid video. Try again.",
  too_large: "The generated file is larger than the media library accepts.",
};

export class MediaGenError extends Error {
  constructor(
    readonly code: MediaGenErrorCode,
    readonly status: number,
    /** Short provider detail for logs and the job's error (never the prompt, never a key). */
    readonly detail?: string,
  ) {
    super(MESSAGES[code]);
  }

  /** Worth another attempt later (the job's retry); a refusal or a configuration problem is not. */
  get retryable(): boolean {
    return this.code === "unavailable" || this.code === "timeout" || this.code === "quota";
  }
}

const POLICY = /safety|blocked|content[_ ]policy|moderation|prohibited|responsible ai|harm/i;
/** Anything that looks like a key in an upstream message is cut out before it is logged or stored. */
const KEYISH = /\b(sk-[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,}|AQ\.[0-9A-Za-z_-]{10,}|Bearer\s+\S+)/g;

export function redact(text: string): string {
  return text.replace(KEYISH, "[redacted]").slice(0, 300);
}

function errorText(body: unknown): { message: string; type: string } {
  const err = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  if (err && typeof err === "object") {
    const e = err as { message?: unknown; type?: unknown; code?: unknown };
    return { message: redact(typeof e.message === "string" ? e.message : ""), type: String(e.type ?? e.code ?? "") };
  }
  return { message: "", type: "" };
}

/** LiteLLM's (or the provider's, passed through) HTTP error as a MediaGenError. */
export function errorFor(status: number, body: unknown): MediaGenError {
  const { message, type } = errorText(body);
  const detail = `HTTP ${status}${type ? ` ${type}` : ""}${message ? `: ${message}` : ""}`;
  if (type === "budget_exceeded" || /budget has been exceeded/i.test(message)) return new MediaGenError("budget", 402, detail);
  if (status === 401 || status === 403 || /key_model_access_denied|not allowed to access model/i.test(message)) {
    return /model/i.test(message) && !/invalid api key|authentication/i.test(message) ? new MediaGenError("model", 503, detail) : new MediaGenError("auth", 503, detail);
  }
  if (/invalid model name|model.*not found|no deployments available/i.test(message)) return new MediaGenError("model", 503, detail);
  if (POLICY.test(message)) return new MediaGenError("refused", 422, detail);
  if (status === 429) return new MediaGenError("quota", 429, detail);
  if (status === 408 || status === 504) return new MediaGenError("timeout", 504, detail);
  if (status === 400 || status === 422) return new MediaGenError("unsupported", 400, detail);
  return new MediaGenError("unavailable", 503, detail);
}

type Fetch = typeof fetch;

/** The endpoint as a metric label (lib/metrics.ts): a fixed name, never the video id in the path. */
export function endpointOf(path: string): string {
  if (path === "/images/generations") return "images";
  if (path === "/images/edits") return "edits";
  if (path === "/videos") return "videos";
  if (path === "/model/info") return "model_info";
  if (/^\/videos\/[^/]+\/content$/.test(path)) return "video_content";
  if (/^\/videos\/[^/]+$/.test(path)) return "video_status";
  return "other";
}

async function call(gw: MediaGateway, path: string, init: RequestInit & { timeoutMs: number; signal?: AbortSignal }, fetchImpl: Fetch): Promise<Response> {
  const started = performance.now();
  try {
    const res = await send(gw, path, init, fetchImpl);
    recordMediaBackend(endpointOf(path), "ok", (performance.now() - started) / 1000, path.startsWith("/videos") ? gw.videoModel : gw.imageModel);
    return res;
  } catch (e) {
    recordMediaBackend(endpointOf(path), e instanceof MediaGenError ? e.code : "error", (performance.now() - started) / 1000, path.startsWith("/videos") ? gw.videoModel : gw.imageModel);
    throw e;
  }
}

async function send(gw: MediaGateway, path: string, init: RequestInit & { timeoutMs: number; signal?: AbortSignal }, fetchImpl: Fetch): Promise<Response> {
  const timeout = AbortSignal.timeout(init.timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${gw.key}`);
  let res: Response;
  try {
    res = await fetchImpl(`${gw.baseUrl}${path}`, { ...init, headers, signal, cache: "no-store" });
  } catch (e) {
    if (init.signal?.aborted) throw new MediaGenError("cancelled", 499);
    if (timeout.aborted || (e as Error).name === "TimeoutError") throw new MediaGenError("timeout", 504, `no answer within ${Math.round(init.timeoutMs / 1000)} s`);
    throw new MediaGenError("unavailable", 503, `LiteLLM could not be reached (${(e as Error).name})`);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw errorFor(res.status, body);
  }
  return res;
}

const cost = (res: Response): number | null => {
  const v = Number(res.headers.get("x-litellm-response-cost"));
  return Number.isFinite(v) && v >= 0 && res.headers.has("x-litellm-response-cost") ? v : null;
};

export type ImageRequest = {
  prompt: string;
  n: number;
  /** "1536x1024", or omitted to let the model choose. */
  size?: string;
  quality?: string;
  background?: string;
  outputFormat?: string;
  /** Image edits: the reference image (variations, restyling, background replacement, reference-guided generation). */
  reference?: { bytes: Buffer; contentType: string; filename: string };
  signal?: AbortSignal;
  timeoutMs: number;
};

export type ImageResult = { images: { bytes: Buffer; revisedPrompt?: string }[]; costUsd: number | null; requests: number };

const B64 = /^[A-Za-z0-9+/=\s]+$/;
const MAX_IMAGE_DOWNLOAD = 40 * 1024 * 1024;

/** Generate (or, with a reference, edit) images. Decoded bytes only: the caller checks they are images. */
export async function generateImages(gw: MediaGateway, req: ImageRequest, fetchImpl: Fetch = fetch): Promise<ImageResult> {
  let res: Response;
  if (req.reference) {
    const form = new FormData();
    form.set("model", gw.imageModel);
    form.set("prompt", req.prompt);
    form.set("n", String(req.n));
    if (req.size) form.set("size", req.size);
    if (req.quality) form.set("quality", req.quality);
    if (req.background) form.set("background", req.background);
    if (req.outputFormat) form.set("output_format", req.outputFormat);
    form.set("image", new Blob([new Uint8Array(req.reference.bytes)], { type: req.reference.contentType }), req.reference.filename);
    res = await call(gw, "/images/edits", { method: "POST", body: form, timeoutMs: req.timeoutMs, signal: req.signal }, fetchImpl);
  } else {
    const body: Record<string, unknown> = { model: gw.imageModel, prompt: req.prompt, n: req.n };
    if (req.size) body.size = req.size;
    if (req.quality) body.quality = req.quality;
    if (req.background) body.background = req.background;
    if (req.outputFormat) body.output_format = req.outputFormat;
    res = await call(gw, "/images/generations", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, timeoutMs: req.timeoutMs, signal: req.signal }, fetchImpl);
  }
  const json = (await res.json().catch(() => null)) as { data?: { b64_json?: unknown; url?: unknown; revised_prompt?: unknown }[] } | null;
  const images: ImageResult["images"] = [];
  for (const d of json?.data ?? []) {
    const revisedPrompt = typeof d.revised_prompt === "string" ? d.revised_prompt.slice(0, 2000) : undefined;
    if (typeof d.b64_json === "string" && d.b64_json && B64.test(d.b64_json.slice(0, 200))) {
      images.push({ bytes: Buffer.from(d.b64_json, "base64"), revisedPrompt });
    } else if (typeof d.url === "string" && /^https:\/\//.test(d.url)) {
      // Some providers answer with a short-lived HTTPS URL instead: fetched once, never with our key.
      const r = await fetchImpl(d.url, { signal: AbortSignal.timeout(req.timeoutMs), cache: "no-store" }).catch(() => null);
      const len = Number(r?.headers.get("content-length") ?? 0);
      if (r?.ok && len <= MAX_IMAGE_DOWNLOAD) images.push({ bytes: Buffer.from(await r.arrayBuffer()), revisedPrompt });
    }
  }
  if (!images.length) throw new MediaGenError("empty", 502);
  return { images, costUsd: cost(res), requests: 1 };
}

export type VideoRequest = { prompt: string; size?: string; seconds?: string; reference?: { bytes: Buffer; contentType: string; filename: string }; timeoutMs: number };
export type VideoState = { id: string; status: "queued" | "in_progress" | "completed" | "failed"; progress: number | null; error?: string };

const VIDEO_ID = /^[A-Za-z0-9_\-=.+/]{1,600}$/;

function videoState(json: unknown): VideoState {
  const j = (json ?? {}) as { id?: unknown; status?: unknown; progress?: unknown; error?: unknown };
  const id = typeof j.id === "string" && VIDEO_ID.test(j.id) ? j.id : "";
  if (!id) throw new MediaGenError("unavailable", 502, "LiteLLM returned no video id");
  const s = String(j.status ?? "");
  const status = s === "completed" || s === "failed" || s === "queued" ? s : "in_progress";
  const err = j.error && typeof j.error === "object" ? (j.error as { message?: unknown }).message : j.error;
  return { id, status, progress: typeof j.progress === "number" ? Math.max(0, Math.min(100, j.progress)) : null, ...(err ? { error: redact(String(err)) } : {}) };
}

export async function startVideo(gw: MediaGateway, req: VideoRequest, fetchImpl: Fetch = fetch): Promise<VideoState & { costUsd: number | null }> {
  let res: Response;
  if (req.reference) {
    const form = new FormData();
    form.set("model", gw.videoModel);
    form.set("prompt", req.prompt);
    if (req.size) form.set("size", req.size);
    if (req.seconds) form.set("seconds", req.seconds);
    form.set("input_reference", new Blob([new Uint8Array(req.reference.bytes)], { type: req.reference.contentType }), req.reference.filename);
    res = await call(gw, "/videos", { method: "POST", body: form, timeoutMs: req.timeoutMs }, fetchImpl);
  } else {
    const body: Record<string, unknown> = { model: gw.videoModel, prompt: req.prompt };
    if (req.size) body.size = req.size;
    if (req.seconds) body.seconds = req.seconds;
    res = await call(gw, "/videos", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, timeoutMs: req.timeoutMs }, fetchImpl);
  }
  return { ...videoState(await res.json().catch(() => null)), costUsd: cost(res) };
}

export async function videoStatus(gw: MediaGateway, id: string, timeoutMs: number, fetchImpl: Fetch = fetch): Promise<VideoState> {
  if (!VIDEO_ID.test(id)) throw new MediaGenError("unavailable", 400, "bad video id");
  const res = await call(gw, `/videos/${encodeURIComponent(id)}`, { method: "GET", timeoutMs }, fetchImpl);
  return videoState(await res.json().catch(() => null));
}

export async function videoContent(gw: MediaGateway, id: string, maxBytes: number, timeoutMs: number, fetchImpl: Fetch = fetch): Promise<{ bytes: Buffer; costUsd: number | null }> {
  if (!VIDEO_ID.test(id)) throw new MediaGenError("unavailable", 400, "bad video id");
  const res = await call(gw, `/videos/${encodeURIComponent(id)}/content`, { method: "GET", timeoutMs }, fetchImpl);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new MediaGenError("too_large", 413, `${len} bytes`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > maxBytes) throw new MediaGenError("too_large", 413, `${bytes.length} bytes`);
  return { bytes, costUsd: cost(res) };
}

/** One alias as LiteLLM's GET /model/info describes it for this key (only what capabilities.ts reads). */
export type AliasInfo = {
  alias: string;
  mode: string | null;
  /** The provider/model behind the alias, when LiteLLM shows it to this key: shown to admins, never used to decide anything. */
  model: string | null;
  supportedEndpoints: string[];
  supportedModalities: string[];
  supportsVision: boolean;
  /** What an admin declared for this alias in LiteLLM's model info (`media_controls`); see capabilities.ts. */
  controls: Record<string, unknown> | null;
  outputCostPerImage: number | null;
};

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Every alias this key may use, with its model info. Throws MediaGenError when LiteLLM cannot be asked. */
export async function aliasInfo(gw: MediaGateway, timeoutMs = 8_000, fetchImpl: Fetch = fetch): Promise<AliasInfo[]> {
  const res = await call(gw, "/model/info", { method: "GET", timeoutMs }, fetchImpl);
  const json = (await res.json().catch(() => null)) as { data?: { model_name?: unknown; model_info?: Record<string, unknown>; litellm_params?: Record<string, unknown> }[] } | null;
  const out: AliasInfo[] = [];
  for (const d of json?.data ?? []) {
    if (typeof d.model_name !== "string") continue;
    const mi = d.model_info ?? {};
    const controls = mi.media_controls && typeof mi.media_controls === "object" && !Array.isArray(mi.media_controls) ? (mi.media_controls as Record<string, unknown>) : null;
    const cpi = Number(mi.output_cost_per_image);
    out.push({
      alias: d.model_name,
      mode: typeof mi.mode === "string" ? mi.mode : null,
      model: typeof d.litellm_params?.model === "string" ? String(d.litellm_params.model).slice(0, 120) : null,
      supportedEndpoints: strings(mi.supported_endpoints),
      supportedModalities: strings(mi.supported_modalities),
      supportsVision: mi.supports_vision === true,
      controls,
      outputCostPerImage: Number.isFinite(cpi) && cpi > 0 ? cpi : null,
    });
  }
  return out;
}
