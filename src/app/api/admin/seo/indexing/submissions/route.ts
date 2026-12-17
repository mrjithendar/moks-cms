import { z } from "zod";
import { getDb } from "@/db";
import { PROVIDERS } from "@/lib/indexing/config";
import { approveSubmissions, cancelSubmissions, requestSubmissions } from "@/lib/indexing/queue";
import { json, parse, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * Search engine submissions (KAN-221, D-426). Admins only; audit-logged (seo.indexing.*).
 * POST `{urls: string[], providers?: ("indexnow" | "bing")[]}` asks for a submission: every URL is checked (public,
 *   published, canonical, this site only); eligible ones wait for approval, the rest come back with their reason
 *   (a private or foreign URL is named by its reason only). Nothing is sent.
 * PATCH `{ids: uuid[], action: "approve" | "cancel", reason?}` approves (records you as the approver; the queue then
 *   sends within each provider's quota) or cancels waiting rows.
 */
const requestInput = z.object({ urls: z.array(z.string().trim().min(1).max(2048)).min(1).max(500), providers: z.array(z.enum(PROVIDERS)).max(2).optional() }).strict();
const decideInput = z.object({ ids: z.array(z.string().regex(UUID)).min(1).max(500), action: z.enum(["approve", "cancel"]), reason: z.string().trim().max(200).optional() }).strict();

export const POST = seoRoute("indexing-request", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(requestInput, ctx.body ?? {});
  const result = await requestSubmissions(await getDb(), ctx.actor, { ...input, reason: "manual" });
  return json({ result }, 201);
});

export const PATCH = seoRoute("indexing-decide", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(decideInput, ctx.body ?? {});
  const db = await getDb();
  const result = input.action === "approve" ? await approveSubmissions(db, ctx.actor, input.ids) : await cancelSubmissions(db, ctx.actor, input.ids, input.reason || "cancelled by an admin");
  return json({ result });
});
