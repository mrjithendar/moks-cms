import { z } from "zod";
import { CallbackError } from "../seo-agent/callbacks";
import { LifecycleError } from "./lifecycle";
import { claimPublication, publishClaimed, PublicationError, verifyPublication, type Publication } from "./publication";

/**
 * publish_flow's calendar mode (D-181, seo-agent app/flows/publish.py) calls these through the callback API
 * (internal-server.ts). Each step checks again: the claim and the publish run the eligibility check, the publish is
 * idempotent (a retried request after a lost response gets the earlier result), and nothing here can skip a
 * requirement. A run that stops half-way leaves its attempt claimed until the lease ends (publication.ts
 * publicationSweep). The flow never sees more than the attempt's status, URL and live-check results.
 */
const UUID = /^[0-9a-f-]{36}$/;

function rethrow(e: unknown): never {
  if (e instanceof PublicationError) throw new CallbackError(e.issues.length ? `${e.message} (${e.issues.slice(0, 5).join("; ")})` : e.message, e.status, e.code);
  if (e instanceof LifecycleError) throw new CallbackError(e.message, e.status, e.code);
  throw e;
}

function idOf(raw: string): string {
  if (!UUID.test(raw)) throw new CallbackError("bad publication id", 400, "bad_request");
  return raw;
}

const summary = (p: Publication) => ({
  id: p.id,
  calendarId: p.calendarId,
  postId: p.postId,
  attempt: p.attempt,
  status: p.status,
  executor: p.executor,
  publicUrl: p.publicUrl,
  publishedAt: p.publishedAt,
  error: p.error,
  errorType: p.errorType,
  verification: p.verification ? { state: p.verification.state, attempts: p.verification.attempts } : null,
});

const claimBody = z.object({ runId: z.string().max(80).nullish() });

/** POST /editorial/publications/:id/claim {runId}: eligibility again, then pending → claimed with a lease. */
export async function publicationClaimCallback(raw: string, body: unknown) {
  const b = claimBody.safeParse(body ?? {});
  if (!b.success) throw new CallbackError("invalid body", 400, "bad_request");
  try {
    const r = await claimPublication(idOf(raw), { runId: b.data.runId ?? null });
    return { claimed: r.claimed, status: r.status, reasons: r.reasons ?? [], replayed: Boolean(r.replayed), publication: summary(r.publication) };
  } catch (e) {
    rethrow(e);
  }
}

const publishBody = z.object({ runId: z.string().max(80).nullish() });

/**
 * POST /editorial/publications/:id/publish {runId?}: publishes a claimed attempt; replays the result of one that
 * published. With runId (D-340), an attempt another run holds is refused; without it (an older agent), as before.
 */
export async function publicationPublishCallback(raw: string, body: unknown = {}) {
  const b = publishBody.safeParse(body ?? {});
  if (!b.success) throw new CallbackError("invalid body", 400, "bad_request");
  try {
    return await publishClaimed(idOf(raw), { runId: b.data.runId ?? null });
  } catch (e) {
    rethrow(e);
  }
}

const verifyBody = z.object({ attempt: z.number().int().min(1).max(10), final: z.boolean() });

/** POST /editorial/publications/:id/verify {attempt, final}: one live check of the published page, stored on the attempt. */
export async function publicationVerifyCallback(raw: string, body: unknown) {
  const b = verifyBody.safeParse(body ?? {});
  if (!b.success) throw new CallbackError("invalid body: attempt (1-10) and final are required", 400, "bad_request");
  try {
    return await verifyPublication(idOf(raw), { attempt: b.data.attempt, final: b.data.final, by: "publish_flow" });
  } catch (e) {
    rethrow(e);
  }
}
