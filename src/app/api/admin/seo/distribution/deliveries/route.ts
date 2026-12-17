import { z } from "zod";
import { getDb } from "@/db";
import { liveAdapters } from "@/lib/distribution/adapters";
import { DIST_CHANNELS } from "@/lib/distribution/config";
import { approveDelivery, cancelDeliveries, closeFollowUp, createPreview, editPreview, reconcileDelivery, resumeChannel, suppressRecipients } from "@/lib/distribution/store";
import { effectiveEnv } from "@/lib/runtime-settings";
import { json, parse, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * Distribution deliveries (KAN-224, D-429). Admins only, same-origin, rate-limited, audit-logged (distribution.*).
 * POST `{postId, channel, audience?, scheduleAt?, title?, body?, mediaAlt?}` prepares a preview from the article's
 *   approved, published revision. Nothing is sent.
 * PATCH `{action, ...}`:
 *   - "edit" `{id, title?, body?, audience?, scheduleAt?, mediaAlt?}`: a new digest; an approval is withdrawn.
 *   - "approve" `{id, digest}`: your approval of exactly that digest (content, audience, account, schedule).
 *   - "cancel" `{ids, reason?}`: unsent deliveries only.
 *   - "reconcile" `{id, outcome?: "sent" | "not_sent", providerUrl?, useLookup?}`: an ambiguous send; only "not sent"
 *     allows a retry.
 *   - "resume" `{channel}`: parked deliveries of one channel after its credential was renewed.
 *   - "follow_up_done" `{id, note}`; "suppress" `{recipients: string[], reason?}` (newsletter; hashed, never stored).
 */
const iso = z.string().trim().max(40).optional();
const createInput = z
  .object({ postId: z.string().regex(UUID), channel: z.enum(DIST_CHANNELS), audience: z.string().trim().max(40).optional(), scheduleAt: iso, title: z.string().max(300).nullable().optional(), body: z.string().max(5000).optional(), mediaAlt: z.string().max(1000).optional() })
  .strict();
const patchInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("edit"), id: z.string().regex(UUID), audience: z.string().trim().max(40).optional(), scheduleAt: iso, title: z.string().max(300).nullable().optional(), body: z.string().max(5000).optional(), mediaAlt: z.string().max(1000).optional() }).strict(),
  z.object({ action: z.literal("approve"), id: z.string().regex(UUID), digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
  z.object({ action: z.literal("cancel"), ids: z.array(z.string().regex(UUID)).min(1).max(200), reason: z.string().trim().max(300).optional() }).strict(),
  z.object({ action: z.literal("reconcile"), id: z.string().regex(UUID), outcome: z.enum(["sent", "not_sent"]).optional(), providerUrl: z.string().trim().max(2048).optional(), useLookup: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("resume"), channel: z.enum(DIST_CHANNELS) }).strict(),
  z.object({ action: z.literal("follow_up_done"), id: z.string().regex(UUID), note: z.string().trim().min(3).max(300) }).strict(),
  z.object({ action: z.literal("suppress"), recipients: z.array(z.string().trim().min(3).max(320)).min(1).max(500), reason: z.enum(["unsubscribed", "bounced", "complaint", "manual"]).optional() }).strict(),
]);

export const POST = seoRoute("distribution-preview", { mutating: true, rate: { max: 60, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(createInput, ctx.body ?? {});
  const env = await effectiveEnv();
  return json({ delivery: await createPreview(await getDb(), ctx.actor, input, { env }) }, 201);
});

export const PATCH = seoRoute("distribution-decide", { mutating: true, rate: { max: 60, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(patchInput, ctx.body ?? {});
  const db = await getDb();
  const env = await effectiveEnv();
  switch (input.action) {
    case "edit": {
      const { id, title, body, mediaAlt, audience, scheduleAt } = input;
      return json({ delivery: await editPreview(db, ctx.actor, id, { title, body, mediaAlt, audience, scheduleAt }, { env }) });
    }
    case "approve":
      return json({ delivery: await approveDelivery(db, ctx.actor, input.id, input.digest, { env }) });
    case "cancel":
      return json({ result: await cancelDeliveries(db, ctx.actor, input.ids, input.reason || "cancelled by an admin") });
    case "reconcile":
      return json({ delivery: await reconcileDelivery(db, ctx.actor, input.id, input, { adapters: liveAdapters(env) }) });
    case "resume":
      return json({ result: await resumeChannel(db, ctx.actor, input.channel, { env }) });
    case "follow_up_done":
      await closeFollowUp(db, ctx.actor, input.id, input.note);
      return json({ ok: true });
    case "suppress":
      return json({ result: await suppressRecipients(db, ctx.actor, input.recipients.map((recipient) => ({ recipient, reason: input.reason }))) });
  }
});
