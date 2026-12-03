import { z } from "zod";
import { CallbackError } from "../seo-agent/callbacks";
import { XApiError, xTopicCheckOne, xTopicsFinish, xTopicsPlan, type XTopicCheckOutcome, type XTopicsPlan } from "./x-topics";

/**
 * The SEO agent's X topic spikes flow (seo-agent app/flows/x_topic_spikes.py, D-140) through the callback API
 * (lib/seo-agent/internal-server.ts). The web app holds the sealed X_BEARER_TOKEN and calls X API v2
 * (GET /2/tweets/counts/recent); the agent never sees the bearer token.
 *
 * - GET  /x-topics/plan     settings, token presence/source (never the token), topics and monthly request budget;
 * - POST /x-topics/check    check one topic against X API now, persist its latest complete day, return the breakdown;
 * - POST /x-topics/finish   create editorial calendar ideas for spikes and record one seo_sync_jobs row for status/cap.
 */
const checkBody = z.object({
  label: z.string().trim().min(1).max(200),
  query: z.string().trim().min(1).max(512),
});

const spikeItem = z.object({
  topic: z.string().min(1).max(200),
  query: z.string().min(1).max(512),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  posts: z.number().int().min(0),
  baseline: z.number().nullable(),
  ratio: z.number().nullable(),
});

const finishBody = z.object({
  spikes: z.array(spikeItem).max(100).default([]),
  requestsSent: z.number().int().min(0).max(1000).default(0),
  checked: z.number().int().min(0).max(1000).default(0),
  refused: z.array(z.object({ topic: z.string().max(200), error: z.string().max(500) })).max(100).default([]),
  notChecked: z.number().int().min(0).max(1000).default(0),
  status: z.enum(["succeeded", "partial", "failed", "skipped"]),
  error: z.string().max(500).nullable().optional(),
  errorCode: z.string().max(50).nullable().optional(),
  flowRunId: z.string().max(100).nullable().optional(),
  slot: z.string().max(40).nullable().optional(),
  trigger: z.enum(["manual", "schedule", "flow"]).optional(),
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  return r.data;
}

const HTTP_BY_CODE: Record<XApiError["code"], { status: number; code: string }> = {
  off: { status: 409, code: "x_off" },
  auth: { status: 422, code: "x_auth" },
  quota: { status: 422, code: "x_quota" },
  rate_limited: { status: 429, code: "x_rate_limited" },
  bad_query: { status: 422, code: "x_bad_query" },
  api: { status: 502, code: "x_api" },
  network: { status: 503, code: "x_network" },
};

export async function xTopicsPlanCallback(opts: { env?: Record<string, string | undefined>; now?: Date } = {}): Promise<XTopicsPlan> {
  return xTopicsPlan(opts);
}

export async function xTopicsCheckCallback(
  body: unknown,
  opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<XTopicCheckOutcome> {
  const topic = parse(checkBody, body);
  try {
    return await xTopicCheckOne(topic, opts);
  } catch (error) {
    if (!(error instanceof XApiError)) throw error;
    const mapped = HTTP_BY_CODE[error.code];
    throw new CallbackError(error.message, mapped.status, mapped.code);
  }
}

export async function xTopicsFinishCallback(body: unknown, now?: Date): Promise<{ ideas: number; usedThisMonth: number }> {
  const data = parse(finishBody, body);
  return xTopicsFinish(data, now);
}
