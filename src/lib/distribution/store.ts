import { runtimeEnv } from "@/lib/runtime-env";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { memberHash } from "../follow/mailchimp";
import { enqueue } from "../jobs";
import { log } from "../log";
import { PostError } from "../posts";
import { siteOrigin } from "../seo-intel/urls";
import type { ChannelAdapter, Recipient, SendOutcome } from "./adapters";
import { audienceAllowed, campaignLink, canonicalOf, CHANNEL_SPECS, defaultText, deliveryDigest, idempotencyKey, safeMedia, textChecks, type Media, type SourceRevision } from "./channels";
import { backoffMs, DIST_CHANNELS, distributionConfig, isDistChannel, type DistChannel, type DistributionConfig } from "./config";

/**
 * KAN-224 (D-429): distribution of an approved, published article, one delivery per channel, audience and account.
 *
 * preview   → built only from the article's approved, published revision (unpublished, trashed, future, redirected
 *             and canonical-elsewhere articles are excluded with the reason; so is a revision edited after its
 *             editorial approval). Status `draft`; its digest covers the exact text, link, media, alt text, audience,
 *             account and schedule (channels.ts). One live delivery per post, channel, audience and account.
 * edit      → a new digest: an approval of the old one is withdrawn (the database refuses a sendable row whose
 *             approved digest differs).
 * approve   → an admin signed in as themselves, for the digest they saw, on an available channel whose account is the
 *             one in the preview, with no blocking check. Audit-logged; the dispatch job is queued for the schedule.
 * stale     → whenever the article changes (new version or content hash) or stops being published, every delivery not
 *             yet sent is marked stale: its approval no longer counts and it is never sent.
 * dispatch  → paused by the switch or DISTRIBUTION_PAUSED. Each due delivery is claimed atomically (approved/retry →
 *             sending), so duplicate events or two workers send it once; each channel is handled on its own, so one
 *             channel's failure leaves the others untouched. Hourly rate limit per channel. Newsletter recipients are
 *             filtered for consent (subscribed only) and the suppression list. Outcomes: sent; throttled → retry with
 *             backoff; timeout or 5xx → ambiguous, never retried until reconciled; expired credentials → parked (that
 *             channel only); other 4xx → failed. Every step is a receipt.
 * reconcile → a provider lookup (GitHub, Mailchimp) or a person decides whether an ambiguous send went out; only
 *             "not sent" allows a retry.
 * rollback  → pause; cancel unsent work; receipts are kept; sent (and ambiguous) deliveries are flagged for a person's
 *             follow-up. Nothing is deleted or reposted.
 */
export const DISTRIBUTION_JOB = "content_distribution";
export const SETTING_KEY = "content_distribution";
const SYSTEM = "system";

type Who = { id: string | null; label: string; role: string };
type Env = Record<string, string | undefined>;

export class DistributionError extends PostError {}

const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(String(v)).toISOString());
const list = (ids: string[]) => `{${[...new Set(ids)].join(",")}}`;

function requireAdmin(who: Who, what: string) {
  if (who.role !== "admin" || !who.id || who.id === SYSTEM) throw new DistributionError(`Only an admin signed in as themselves can ${what}.`, 403);
}

// --- Settings ----------------------------------------------------------------------------------------------------

export type DistributionSettings = { paused: boolean };

export async function getDistributionSettings(db: Db): Promise<DistributionSettings> {
  const [row] = await db.select({ value: schema.setting.value }).from(schema.setting).where(eq(schema.setting.key, SETTING_KEY));
  return { paused: (row?.value as { paused?: unknown } | undefined)?.paused === true };
}

export async function saveDistributionSettings(db: Db, who: Who, patch: Partial<DistributionSettings>, deps: { enqueueJob?: typeof enqueue } = {}): Promise<DistributionSettings> {
  requireAdmin(who, "pause or resume distribution");
  const before = await getDistributionSettings(db);
  const next = { paused: typeof patch.paused === "boolean" ? patch.paused : before.paused };
  await db
    .insert(schema.setting)
    .values({ key: SETTING_KEY, value: next, updatedBy: who.id })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: next, updatedBy: who.id, updatedAt: new Date() } });
  await audit(who, "distribution.settings", undefined, { before, after: next }, { severity: next.paused !== before.paused ? "warning" : "info", db });
  // Resumed: a job that ran while paused sent nothing, so look again for what is due now (only approved rows are sent).
  if (before.paused && !next.paused) {
    await (deps.enqueueJob ?? enqueue)(DISTRIBUTION_JOB, {}, { dedupeKey: `${DISTRIBUTION_JOB}:unpaused:${Date.now()}`, maxAttempts: 3 }).catch((err) => log.warn("could not queue the distribution job", { err }));
  }
  return next;
}

// --- Source revision ---------------------------------------------------------------------------------------------

export type SourceCheck = { ok: true; source: SourceRevision; notes: string[] } | { ok: false; reason: string };

type PostRow = {
  id: string;
  collection: string;
  slug: string;
  title: string;
  description: string;
  social_title: string | null;
  social_description: string | null;
  canonical_url: string | null;
  featured_image: unknown;
  social_image: unknown;
  status: string;
  published_at: unknown;
  deleted_at: unknown;
  noindex: boolean;
  members_only: boolean;
  version: number;
  hash: string;
  governed: boolean;
  approved_rev: boolean;
  redirected: boolean;
};

const asImage = (v: unknown): { src: string; alt: string } | null => {
  const o = (typeof v === "string" ? JSON.parse(v) : v) as { src?: unknown; alt?: unknown } | null;
  return o && typeof o.src === "string" && o.src ? { src: o.src, alt: typeof o.alt === "string" ? o.alt : "" } : null;
};

/**
 * The article's approved, published revision, or why it cannot be distributed. A post under publishing governance
 * (a calendar item, Phase 12) counts only when its current content hash is the one a person approved or published;
 * a post published in the editor is approved by that person's Publish (D-94).
 */
export async function loadSource(db: Db, postId: string, now = new Date(), origin = siteOrigin()): Promise<SourceCheck> {
  if (!/^[0-9a-f-]{36}$/.test(postId)) return { ok: false, reason: "not_found" };
  const [p] = rowsOf<PostRow>(
    await db.execute(sql`
      select p.id, p.collection, p.slug, p.title, p.description, p.social_title, p.social_description, p.canonical_url, p.featured_image, p.social_image,
        p.status, p.published_at, p.deleted_at, p.noindex, p.members_only, p.version, editorial_content_hash(p.id) as hash,
        exists (select 1 from seo_editorial_calendar c where c.post_id = p.id) as governed,
        (exists (select 1 from seo_editorial_calendar c where c.post_id = p.id and c.approved_content_hash = editorial_content_hash(p.id))
          or exists (select 1 from seo_publication_audit a where a.post_id = p.id and a.content_hash = editorial_content_hash(p.id) and a.event in ('approved', 'published', 'rolled_back'))) as approved_rev,
        exists (select 1 from redirect r where r.from_path = '/' || p.collection || '/' || p.slug) as redirected
      from post p where p.id = ${postId}`),
  );
  if (!p) return { ok: false, reason: "not_found" };
  if (p.deleted_at) return { ok: false, reason: "deleted" };
  const published = p.published_at ? new Date(String(p.published_at)) : null;
  if (p.status !== "published" || !published || published.getTime() > now.getTime()) return { ok: false, reason: "unpublished" };
  if (p.redirected) return { ok: false, reason: "redirected" };
  if (p.governed && !p.approved_rev) return { ok: false, reason: "edited_after_approval" };
  const source: SourceRevision = {
    postId: p.id,
    version: Number(p.version),
    contentHash: String(p.hash),
    collection: p.collection,
    slug: p.slug,
    title: p.title,
    description: p.description,
    socialTitle: p.social_title,
    socialDescription: p.social_description,
    canonicalUrl: p.canonical_url,
    image: asImage(p.social_image) ?? asImage(p.featured_image),
  };
  if (!canonicalOf(source, origin)) return { ok: false, reason: "canonical_elsewhere" };
  const notes: string[] = [];
  if (p.noindex) notes.push("The article is kept out of search engines (noindex); visitors can still read it.");
  if (p.members_only) notes.push("The article is members only: readers who follow the link see the first part and a sign-in prompt.");
  return { ok: true, source, notes };
}

export const EXCLUSION_TEXT: Record<string, string> = {
  not_found: "No such article.",
  deleted: "The article is in the trash.",
  unpublished: "The article is not published (draft, in review, scheduled, archived or dated in the future). Only published articles are distributed.",
  redirected: "The article's address redirects elsewhere.",
  edited_after_approval: "The article was edited after its editorial approval: approve it again in the Calendar before distributing it.",
  canonical_elsewhere: "The article's canonical URL is on another site.",
};

// --- Deliveries ----------------------------------------------------------------------------------------------------

export type Delivery = {
  id: string;
  postId: string;
  postVersion: number;
  channel: DistChannel;
  audience: string;
  account: string;
  scheduleAt: string;
  title: string | null;
  body: string;
  link: string;
  media: Media | null;
  campaign: Record<string, string>;
  checks: { text: string; blocking: boolean }[];
  digest: string;
  status: string;
  statusReason: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  providerRef: string | null;
  providerUrl: string | null;
  sentAt: string | null;
  followUpRequired: boolean;
  followUpNote: string | null;
  createdAt: string;
};

function toDelivery(r: Record<string, unknown>): Delivery {
  const j = <T>(v: unknown, d: T): T => (v === null || v === undefined ? d : typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
  return {
    id: String(r.id),
    postId: String(r.post_id),
    postVersion: Number(r.post_version),
    channel: r.channel as DistChannel,
    audience: String(r.audience),
    account: String(r.account),
    scheduleAt: iso(r.schedule_at)!,
    title: (r.title as string | null) ?? null,
    body: String(r.body),
    link: String(r.link),
    media: j<Media | null>(r.media, null),
    campaign: j<Record<string, string>>(r.campaign, {}),
    checks: j<Delivery["checks"]>(r.checks, []),
    digest: String(r.digest),
    status: String(r.status),
    statusReason: (r.status_reason as string | null) ?? null,
    approvedBy: (r.approved_by_label as string | null) ?? null,
    approvedAt: iso(r.approved_at),
    attempts: Number(r.attempts),
    nextAttemptAt: iso(r.next_attempt_at),
    lastError: (r.last_error as string | null) ?? null,
    providerRef: (r.provider_ref as string | null) ?? null,
    providerUrl: (r.provider_url as string | null) ?? null,
    sentAt: iso(r.sent_at),
    followUpRequired: Boolean(r.follow_up_required),
    followUpNote: (r.follow_up_note as string | null) ?? null,
    createdAt: iso(r.created_at)!,
  };
}

async function getRow(db: Db, id: string): Promise<Delivery | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const [r] = rowsOf<Record<string, unknown>>(await db.execute(sql`select * from content_distribution where id = ${id}`));
  return r ? toDelivery(r) : null;
}

async function receipt(db: Db, d: Pick<Delivery, "id" | "postId" | "channel">, event: string, actor: string, extra: { key?: string | null; httpStatus?: number | null; providerRef?: string | null; providerUrl?: string | null; detail?: Record<string, unknown> } = {}) {
  await db.insert(schema.contentDistributionReceipt).values({
    deliveryId: d.id,
    postId: d.postId,
    channel: d.channel,
    event,
    idempotencyKey: extra.key ?? null,
    httpStatus: extra.httpStatus ?? null,
    providerRef: extra.providerRef ?? null,
    providerUrl: extra.providerUrl ?? null,
    detail: extra.detail ?? {},
    actor: actor.slice(0, 200),
  });
}

export type PreviewInput = { postId: string; channel: DistChannel; audience?: string; scheduleAt?: string; title?: string | null; body?: string; mediaAlt?: string };
export type PreviewDeps = { env?: Env; now?: Date; origin?: URL; mediaHosts?: string[] };

function compose(src: SourceRevision, notes: string[], channel: DistChannel, id: string, input: Omit<PreviewInput, "postId" | "channel">, cfg: DistributionConfig, origin: URL, mediaHosts: string[], now: Date) {
  const spec = CHANNEL_SPECS[channel];
  const audience = input.audience?.trim() || spec.audiences[0] || "";
  const state = cfg.channels[channel];
  const account = state.account ?? "not configured";
  const canonical = canonicalOf(src, origin)!;
  const { link, campaign } = campaignLink(canonical, channel, src.slug, id);
  const base = defaultText(channel, src, link);
  const title = input.title === undefined ? base.title : input.title?.trim() || null;
  const body = input.body === undefined ? base.body : input.body.trim();
  const m = safeMedia(channel, src.image, origin, mediaHosts);
  let media = m.media;
  const checks = [...m.checks];
  if (media && input.mediaAlt?.trim()) {
    media = { ...media, alt: input.mediaAlt.trim().slice(0, 1000) };
    checks.splice(checks.findIndex((c) => c.blocking && /alternative text/.test(c.text)), 1);
  }
  checks.push(...textChecks(channel, { title, body }, link, origin));
  if (!audienceAllowed(channel, audience)) checks.push({ text: channel === "github" ? "Name the issue to post on, as issue:<number>." : `Audience must be one of: ${spec.audiences.join(", ")}.`, blocking: true });
  if (!state.available) checks.push({ text: `${spec.label} is disabled: ${state.why}`, blocking: true });
  for (const n of notes) checks.push({ text: n, blocking: false });
  const scheduleAt = input.scheduleAt ? new Date(input.scheduleAt) : now;
  if (Number.isNaN(scheduleAt.getTime())) throw new DistributionError("The schedule is not a valid date.", 400);
  const digest = deliveryDigest({ postId: src.postId, postVersion: src.version, sourceHash: src.contentHash, channel, audience, account, scheduleAt: scheduleAt.toISOString(), title, body, link, media });
  return { audience, account, title, body, link, campaign, media, checks, scheduleAt, digest };
}

/** Build a preview (status draft) from the approved revision. Nothing is sent. */
export async function createPreview(db: Db, who: Who, input: PreviewInput, deps: PreviewDeps = {}): Promise<Delivery> {
  requireAdmin(who, "prepare a distribution");
  if (!isDistChannel(input.channel)) throw new DistributionError("Unknown channel.", 400);
  const now = deps.now ?? new Date();
  const origin = deps.origin ?? siteOrigin(deps.env);
  const src = await loadSource(db, input.postId, now, origin);
  if (!src.ok) throw new DistributionError(EXCLUSION_TEXT[src.reason] ?? src.reason, 409, [src.reason]);
  const cfg = distributionConfig(await runtimeEnv(deps.env));
  const id = randomUUID();
  const c = compose(src.source, src.notes, input.channel, id, input, cfg, origin, deps.mediaHosts ?? [], now);
  const [dup] = rowsOf<{ id: string; status: string }>(
    await db.execute(sql`select id, status from content_distribution where post_id = ${input.postId} and channel = ${input.channel} and audience = ${c.audience} and account = ${c.account} and status not in ('stale', 'failed', 'cancelled') limit 1`),
  );
  if (dup) throw new DistributionError(`This article already has a ${CHANNEL_SPECS[input.channel].label} delivery for that audience and account (${dup.status}); it is never sent twice.`, 409, [dup.id]);
  const [row] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      insert into content_distribution (id, post_id, post_version, source_hash, channel, audience, account, schedule_at, title, body, link, media, campaign, checks, digest, status, created_by)
      values (${id}, ${src.source.postId}, ${src.source.version}, ${src.source.contentHash}, ${input.channel}, ${c.audience}, ${c.account}, ${c.scheduleAt.toISOString()}, ${c.title}, ${c.body}, ${c.link},
        ${c.media ? JSON.stringify(c.media) : null}::jsonb, ${JSON.stringify(c.campaign)}::jsonb, ${JSON.stringify(c.checks)}::jsonb, ${c.digest}, 'draft', ${who.label.slice(0, 200)})
      returning *`),
  );
  await audit(who, "distribution.preview", id, { postId: input.postId, channel: input.channel, audience: c.audience, account: c.account }, { db });
  return toDelivery(row!);
}

/**
 * Change a preview's text, alt text, audience or schedule. The digest changes, so an approval is withdrawn (the row
 * goes back to draft). A delivery that is sending, sent, ambiguous, stale or cancelled cannot be edited.
 */
export async function editPreview(db: Db, who: Who, id: string, patch: Omit<PreviewInput, "postId" | "channel">, deps: PreviewDeps = {}): Promise<Delivery> {
  requireAdmin(who, "edit a distribution");
  const cur = await getRow(db, id);
  if (!cur) throw new DistributionError("No such delivery.", 404);
  if (!["draft", "approved", "retry", "parked"].includes(cur.status)) throw new DistributionError(`A ${cur.status} delivery cannot be edited.`, 409);
  const now = deps.now ?? new Date();
  const origin = deps.origin ?? siteOrigin(deps.env);
  const src = await loadSource(db, cur.postId, now, origin);
  if (!src.ok || src.source.version !== cur.postVersion || src.source.contentHash !== (await sourceHashOf(db, id))) {
    await markStale(db, [cur], src.ok ? "The article changed since this preview was made." : (EXCLUSION_TEXT[src.reason] ?? src.reason));
    throw new DistributionError("The article changed since this preview was made: prepare a new one.", 409);
  }
  const cfg = distributionConfig(await runtimeEnv(deps.env));
  const c = compose(
    src.source,
    src.notes,
    cur.channel,
    id,
    { audience: patch.audience ?? cur.audience, scheduleAt: patch.scheduleAt ?? cur.scheduleAt, title: patch.title === undefined ? cur.title : patch.title, body: patch.body ?? cur.body, mediaAlt: patch.mediaAlt ?? cur.media?.alt },
    cfg,
    origin,
    deps.mediaHosts ?? [],
    now,
  );
  const withdrawn = cur.status !== "draft" && c.digest !== cur.digest;
  const [row] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      update content_distribution set audience = ${c.audience}, account = ${c.account}, schedule_at = ${c.scheduleAt.toISOString()}, title = ${c.title}, body = ${c.body}, link = ${c.link},
        media = ${c.media ? JSON.stringify(c.media) : null}::jsonb, checks = ${JSON.stringify(c.checks)}::jsonb, digest = ${c.digest},
        status = case when ${c.digest} = digest then status else 'draft' end,
        approved_by = case when ${c.digest} = digest then approved_by else null end, approved_by_label = case when ${c.digest} = digest then approved_by_label else null end,
        approved_at = case when ${c.digest} = digest then approved_at else null end, approved_digest = case when ${c.digest} = digest then approved_digest else null end,
        idempotency_key = case when ${c.digest} = digest then idempotency_key else null end,
        status_reason = case when ${c.digest} = digest then status_reason else ${withdrawn ? "Edited after approval: approve again." : null} end, updated_at = now()
      where id = ${id} and status in ('draft', 'approved', 'retry', 'parked') returning *`),
  );
  if (!row) throw new DistributionError("The delivery changed meanwhile; reload.", 409);
  await audit(who, "distribution.edited", id, { approvalWithdrawn: withdrawn }, { db, severity: withdrawn ? "notice" : "info" });
  return toDelivery(row);
}

async function sourceHashOf(db: Db, id: string): Promise<string | null> {
  const [r] = rowsOf<{ source_hash: string }>(await db.execute(sql`select source_hash from content_distribution where id = ${id}`));
  return r?.source_hash ?? null;
}

async function markStale(db: Db, rows: Pick<Delivery, "id" | "postId" | "channel">[], why: string): Promise<number> {
  if (!rows.length) return 0;
  const done = rowsOf<{ id: string }>(
    await db.execute(sql`update content_distribution set status = 'stale', status_reason = ${why.slice(0, 300)}, next_attempt_at = null, updated_at = now() where id = any(${list(rows.map((r) => r.id))}::uuid[]) and status in ('draft', 'approved', 'retry', 'parked') returning id`),
  );
  for (const r of rows.filter((x) => done.some((d) => d.id === x.id))) await receipt(db, r, "stale", SYSTEM, { detail: { reason: why.slice(0, 300) } });
  if (done.length) await audit({ id: null, label: SYSTEM }, "distribution.stale", undefined, { count: done.length, ids: done.map((d) => d.id), why: why.slice(0, 300) }, { db, severity: "notice" });
  return done.length;
}

/**
 * Every delivery not yet sent whose article changed (version or content hash), left publication, or was edited after
 * its editorial approval becomes stale: its approval no longer counts.
 */
export async function invalidateStale(db: Db, now = new Date(), origin = siteOrigin()): Promise<number> {
  const open = rowsOf<{ id: string; post_id: string; channel: DistChannel; post_version: number; source_hash: string }>(
    await db.execute(sql`select id, post_id, channel, post_version, source_hash from content_distribution where status in ('draft', 'approved', 'retry', 'parked')`),
  );
  let n = 0;
  const byPost = new Map<string, typeof open>();
  for (const r of open) byPost.set(r.post_id, [...(byPost.get(r.post_id) ?? []), r]);
  for (const [postId, rows] of byPost) {
    const src = await loadSource(db, postId, now, origin);
    const stale = rows.filter((r) => !src.ok || src.source.version !== Number(r.post_version) || src.source.contentHash !== r.source_hash);
    const why = src.ok ? "The article was edited after this delivery was prepared or approved." : (EXCLUSION_TEXT[src.reason] ?? src.reason);
    n += await markStale(
      db,
      stale.map((r) => ({ id: r.id, postId: r.post_id, channel: r.channel })),
      why,
    );
  }
  return n;
}

export type ApproveDeps = { env?: Env; now?: Date; origin?: URL; enqueueJob?: typeof enqueue };

/** An admin's approval of one delivery exactly as they saw it (its digest). */
export async function approveDelivery(db: Db, who: Who, id: string, seenDigest: string, deps: ApproveDeps = {}): Promise<Delivery> {
  requireAdmin(who, "approve a distribution");
  const now = deps.now ?? new Date();
  const origin = deps.origin ?? siteOrigin(deps.env);
  await invalidateStale(db, now, origin);
  const cur = await getRow(db, id);
  if (!cur) throw new DistributionError("No such delivery.", 404);
  if (cur.status === "stale") throw new DistributionError(`This delivery is stale: ${cur.statusReason ?? "the article changed"}. Prepare a new one.`, 409);
  if (cur.status !== "draft") throw new DistributionError(`A ${cur.status} delivery cannot be approved.`, 409);
  if (seenDigest !== cur.digest) throw new DistributionError("The delivery changed since you looked at it: review it again.", 409);
  const cfg = distributionConfig(await runtimeEnv(deps.env));
  const state = cfg.channels[cur.channel];
  if (!state.available) throw new DistributionError(`${CHANNEL_SPECS[cur.channel].label} is disabled: ${state.why}`, 409);
  if (state.account !== cur.account) throw new DistributionError(`The configured account is now ${state.account}, not ${cur.account}: prepare a new preview.`, 409);
  const blocking = cur.checks.filter((c) => c.blocking && !/is disabled/.test(c.text));
  if (blocking.length) throw new DistributionError("Fix these first.", 409, blocking.map((c) => c.text));
  if (cur.channel === "newsletter" && (await alreadyEmailed(db, cur.postId))) throw new DistributionError("The new-post announcement already emailed this article to subscribers: it is not sent again.", 409);
  const key = idempotencyKey(cur.id, cur.digest);
  const [row] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      update content_distribution set status = 'approved', approved_by = ${who.id}, approved_by_label = ${who.label.slice(0, 200)}, approved_at = ${now.toISOString()},
        approved_digest = digest, idempotency_key = ${key}, next_attempt_at = schedule_at, status_reason = null, updated_at = now()
      where id = ${id} and status = 'draft' and digest = ${seenDigest} returning *`),
  );
  if (!row) throw new DistributionError("The delivery changed meanwhile; reload.", 409);
  const d = toDelivery(row);
  await receipt(db, d, "approved", who.label, { key, detail: { digest: d.digest, audience: d.audience, account: d.account, scheduleAt: d.scheduleAt } });
  await audit(who, "distribution.approved", id, { postId: d.postId, channel: d.channel, audience: d.audience, account: d.account, scheduleAt: d.scheduleAt, digest: d.digest }, { db, severity: "notice" });
  const runAt = new Date(Math.max(now.getTime(), new Date(d.scheduleAt).getTime()));
  await (deps.enqueueJob ?? enqueue)(DISTRIBUTION_JOB, { deliveryId: id }, { dedupeKey: `${DISTRIBUTION_JOB}:${id}:${runAt.toISOString()}`, runAt, maxAttempts: 3 }).catch((err) => log.warn("could not queue the distribution job", { err }));
  return d;
}

/** The new-post announcement (D-187) already emailed this article to the whole audience. */
async function alreadyEmailed(db: Db, postId: string): Promise<boolean> {
  const [r] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from post_announcement where post_id = ${postId} and email_status = 'sent'`));
  return Number(r?.n ?? 0) > 0;
}

// --- Suppression -----------------------------------------------------------------------------------------------------

const HASH = /^[0-9a-f]{32}$/;

/** Suppress newsletter recipients by address (hashed here, never stored) or by Mailchimp member hash. */
export async function suppressRecipients(db: Db, who: Who, entries: { recipient: string; reason?: "unsubscribed" | "bounced" | "complaint" | "manual" }[]): Promise<{ added: number }> {
  requireAdmin(who, "change the suppression list");
  let added = 0;
  for (const e of entries) {
    const v = e.recipient.trim().toLowerCase();
    const hash = HASH.test(v) ? v : v.includes("@") ? memberHash(v) : null;
    if (!hash) continue;
    const r = await db
      .insert(schema.contentDistributionSuppression)
      .values({ channel: "newsletter", recipientHash: hash, reason: e.reason ?? "manual", createdBy: who.label.slice(0, 200) })
      .onConflictDoNothing()
      .returning({ id: schema.contentDistributionSuppression.id });
    added += r.length;
  }
  if (added) await audit(who, "distribution.suppressed", undefined, { channel: "newsletter", added }, { db });
  return { added };
}

/** Who may receive a newsletter delivery: confirmed subscribers (double opt-in) not on the suppression list. Counts only leave this function. */
export async function eligibleRecipients(db: Db, recipients: Recipient[]): Promise<{ addresses: string[]; counts: { audience: number; eligible: number; noConsent: number; suppressed: number } }> {
  const suppressed = new Set(rowsOf<{ h: string }>(await db.execute(sql`select recipient_hash as h from content_distribution_suppression where channel = 'newsletter'`)).map((r) => r.h));
  let noConsent = 0;
  let sup = 0;
  const addresses: string[] = [];
  const seen = new Set<string>();
  for (const r of recipients) {
    if (seen.has(r.hash)) continue;
    seen.add(r.hash);
    if (r.status !== "subscribed") noConsent++;
    else if (suppressed.has(r.hash)) sup++;
    else addresses.push(r.address);
  }
  return { addresses, counts: { audience: seen.size, eligible: addresses.length, noConsent, suppressed: sup } };
}

// --- Dispatch ------------------------------------------------------------------------------------------------------

export type DispatchDeps = { env?: Env; now?: Date; origin?: URL; adapters?: Partial<Record<DistChannel, ChannelAdapter>>; siteName?: string; enqueueJob?: typeof enqueue; onlyId?: string };
export type ChannelResult = { channel: DistChannel; sent: number; retry: number; ambiguous: number; parked: number; failed: number; deferred: number; reconciled: number };
export type DispatchResult = { paused: boolean; stale: number; channels: ChannelResult[] };

/** The provider call with a deadline: a send that does not answer in time is ambiguous (it may have gone out). */
async function sendWithTimeout(adapter: ChannelAdapter, input: Parameters<ChannelAdapter["send"]>[0], ms: number): Promise<SendOutcome> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SendOutcome>((resolve) => {
    timer = setTimeout(() => {
      ctl.abort();
      resolve({ kind: "ambiguous", detail: "Timed out waiting for the provider." });
    }, ms);
  });
  try {
    return await Promise.race([adapter.send(input, ctl.signal).catch((): SendOutcome => ({ kind: "ambiguous", detail: "The adapter failed before an answer arrived." })), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function sentInLastHour(db: Db, channel: DistChannel, now: Date): Promise<{ n: number; oldest: string | null }> {
  const [r] = rowsOf<{ n: number; oldest: string | null }>(
    await db.execute(sql`select count(*)::int as n, min(created_at)::text as oldest from content_distribution_receipt where channel = ${channel} and event in ('sent', 'reconciled_sent') and created_at > ${new Date(now.getTime() - 3_600_000).toISOString()}`),
  );
  return { n: Number(r?.n ?? 0), oldest: r?.oldest ?? null };
}

/**
 * Send what is due. Each delivery is claimed atomically, so a duplicate event or a second worker sends nothing more;
 * each channel is processed on its own (an error in one never stops another).
 */
export async function processDistribution(db: Db, deps: DispatchDeps = {}): Promise<DispatchResult> {
  const now = deps.now ?? new Date();
  const origin = deps.origin ?? siteOrigin(deps.env);
  const cfg = distributionConfig(await runtimeEnv(deps.env));
  const settings = await getDistributionSettings(db);
  const results = new Map<DistChannel, ChannelResult>(DIST_CHANNELS.map((c) => [c, { channel: c, sent: 0, retry: 0, ambiguous: 0, parked: 0, failed: 0, deferred: 0, reconciled: 0 }]));
  if (settings.paused || cfg.pausedByEnv) return { paused: true, stale: 0, channels: [...results.values()] };
  const stale = await invalidateStale(db, now, origin);
  const adapters = deps.adapters ?? {};
  // Ambiguous sends first: a provider lookup decides them where the channel offers one.
  for (const r of rowsOf<Record<string, unknown>>(await db.execute(sql`select * from content_distribution where status = 'ambiguous' ${deps.onlyId ? sql`and id = ${deps.onlyId}` : sql``} order by updated_at`))) {
    const d = toDelivery(r);
    const a = adapters[d.channel];
    if (!a?.lookup) continue;
    try {
      if (await reconcileWithLookup(db, d, r.idempotency_key as string, a, { id: null, label: SYSTEM })) results.get(d.channel)!.reconciled++;
    } catch (err) {
      log.warn("distribution lookup failed", { channel: d.channel, err });
    }
  }
  const due = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select * from content_distribution where status in ('approved', 'retry') and schedule_at <= ${now.toISOString()} and (next_attempt_at is null or next_attempt_at <= ${now.toISOString()})
      ${deps.onlyId ? sql`and id = ${deps.onlyId}` : sql``} order by schedule_at, created_at`),
  );
  for (const r of due) {
    const d = toDelivery(r);
    const res = results.get(d.channel)!;
    try {
      await dispatchOne(db, d, r.idempotency_key as string, cfg, adapters[d.channel], res, now, deps);
    } catch (err) {
      // An error here (database, adapter bug) leaves this delivery for the next run and the other channels untouched.
      log.warn("distribution dispatch failed for one delivery", { channel: d.channel, err });
    }
  }
  return { paused: false, stale, channels: [...results.values()] };
}

async function park(db: Db, d: Delivery, why: string, res: ChannelResult, extra: { httpStatus?: number } = {}) {
  await db.execute(sql`update content_distribution set status = 'parked', status_reason = ${why.slice(0, 300)}, last_error = ${why.slice(0, 300)}, updated_at = now() where id = ${d.id} and status in ('approved', 'retry', 'sending')`);
  await receipt(db, d, "parked", SYSTEM, { httpStatus: extra.httpStatus ?? null, detail: { reason: why.slice(0, 300) } });
  res.parked++;
}

async function dispatchOne(db: Db, d: Delivery, key: string, cfg: DistributionConfig, adapter: ChannelAdapter | undefined, res: ChannelResult, now: Date, deps: DispatchDeps) {
  const state = cfg.channels[d.channel];
  if (!state.available || !adapter) return park(db, d, state.available ? "No adapter for this channel in this process." : `${CHANNEL_SPECS[d.channel].label} is disabled: ${state.why}`, res);
  if (state.account !== d.account) return park(db, d, `The configured account changed (${state.account ?? "none"}); the approval named ${d.account}.`, res);
  const rate = await sentInLastHour(db, d.channel, now);
  if (rate.n >= cfg.rates[d.channel]) {
    const next = new Date(Math.max(now.getTime() + 60_000, (rate.oldest ? new Date(rate.oldest).getTime() : now.getTime()) + 3_600_000));
    await db.execute(sql`update content_distribution set next_attempt_at = ${next.toISOString()}, status_reason = ${`Rate limit: ${cfg.rates[d.channel]} an hour.`}, updated_at = now() where id = ${d.id}`);
    res.deferred++;
    return;
  }
  // Claim: only one caller moves it to sending.
  const claimed = rowsOf<{ id: string; attempts: number }>(
    await db.execute(sql`update content_distribution set status = 'sending', attempts = attempts + 1, updated_at = now() where id = ${d.id} and status in ('approved', 'retry') and approved_digest = digest returning id, attempts`),
  );
  if (!claimed.length) return;
  const attempt = Number(claimed[0]!.attempts);
  let recipients: string[] | undefined;
  let counts: Record<string, number> | undefined;
  if (d.channel === "newsletter") {
    if (await alreadyEmailed(db, d.postId)) {
      await finish(db, d, "failed", "The new-post announcement already emailed this article to subscribers.", res);
      return;
    }
    if (!adapter.recipients) return park(db, d, "The newsletter adapter cannot list recipients.", res);
    const r = await eligibleRecipients(db, await adapter.recipients());
    recipients = r.addresses;
    counts = r.counts;
    if (!recipients.length) {
      await finish(db, d, "failed", "No recipient passed consent and suppression.", res, { detail: counts });
      return;
    }
  }
  await receipt(db, d, "attempt", SYSTEM, { key, detail: { attempt, ...(counts ? { recipients: counts } : {}) } });
  const out = await sendWithTimeout(
    adapter,
    { deliveryId: d.id, idempotencyKey: key, channel: d.channel, audience: d.audience, account: d.account, title: d.title, body: d.body, link: d.link, media: d.media, siteName: deps.siteName ?? "Jithendar.com", recipients },
    cfg.timeoutMs,
  );
  switch (out.kind) {
    case "sent":
      await db.execute(sql`update content_distribution set status = 'sent', sent_at = ${now.toISOString()}, provider_ref = ${out.providerRef}, provider_url = ${out.providerUrl}, last_error = null, status_reason = null, next_attempt_at = null, updated_at = now() where id = ${d.id}`);
      await receipt(db, d, "sent", SYSTEM, { key, httpStatus: out.httpStatus ?? null, providerRef: out.providerRef, providerUrl: out.providerUrl, detail: { ...(out.detail ?? {}), ...(counts ? { recipients: counts } : {}) } });
      res.sent++;
      return;
    case "throttled": {
      if (attempt >= cfg.maxAttempts) return finish(db, d, "failed", `Throttled ${attempt} times: ${out.detail}`, res, { httpStatus: out.httpStatus });
      const next = new Date(now.getTime() + backoffMs(attempt, cfg, out.retryAfterMs));
      await db.execute(sql`update content_distribution set status = 'retry', next_attempt_at = ${next.toISOString()}, last_error = ${out.detail.slice(0, 300)}, updated_at = now() where id = ${d.id}`);
      await receipt(db, d, "throttled", SYSTEM, { key, httpStatus: out.httpStatus ?? null, detail: { nextAttemptAt: next.toISOString(), detail: out.detail.slice(0, 300) } });
      res.retry++;
      await (deps.enqueueJob ?? enqueue)(DISTRIBUTION_JOB, { deliveryId: d.id }, { dedupeKey: `${DISTRIBUTION_JOB}:${d.id}:${next.toISOString()}`, runAt: next, maxAttempts: 3 }).catch(() => {});
      return;
    }
    case "ambiguous":
      await db.execute(sql`update content_distribution set status = 'ambiguous', status_reason = 'Outcome unknown: reconcile before any retry.', last_error = ${out.detail.slice(0, 300)}, updated_at = now() where id = ${d.id}`);
      await receipt(db, d, "ambiguous", SYSTEM, { key, httpStatus: out.httpStatus ?? null, detail: { detail: out.detail.slice(0, 300) } });
      res.ambiguous++;
      return;
    case "credentials":
      return park(db, d, `The ${CHANNEL_SPECS[d.channel].label} credential was refused or has expired: renew it, then resume the channel. ${out.detail}`.trim(), res, { httpStatus: out.httpStatus });
    case "rejected":
      return finish(db, d, "failed", out.detail, res, { httpStatus: out.httpStatus });
  }
}

async function finish(db: Db, d: Delivery, status: "failed", why: string, res: ChannelResult, extra: { httpStatus?: number; detail?: Record<string, unknown> } = {}) {
  await db.execute(sql`update content_distribution set status = ${status}, status_reason = ${why.slice(0, 300)}, last_error = ${why.slice(0, 300)}, next_attempt_at = null, updated_at = now() where id = ${d.id}`);
  await receipt(db, d, "failed", SYSTEM, { httpStatus: extra.httpStatus ?? null, detail: { reason: why.slice(0, 300), ...(extra.detail ?? {}) } });
  res.failed++;
}

// --- Reconciliation and recovery -----------------------------------------------------------------------------------

type Actor = { id: string | null; label: string };

async function reconcileWithLookup(db: Db, d: Delivery, key: string, adapter: ChannelAdapter, actor: Actor): Promise<boolean> {
  const found = await adapter.lookup!({ idempotencyKey: key, audience: d.audience, account: d.account });
  if (found.kind === "unknown") return false;
  return applyReconcile(db, d, key, found.kind === "found" ? "sent" : "not_sent", actor, found.kind === "found" ? { providerRef: found.providerRef, providerUrl: found.providerUrl } : {}, "provider lookup");
}

async function applyReconcile(db: Db, d: Delivery, key: string, outcome: "sent" | "not_sent", actor: Actor, ref: { providerRef?: string | null; providerUrl?: string | null }, how: string): Promise<boolean> {
  const rows =
    outcome === "sent"
      ? rowsOf(
          await db.execute(sql`update content_distribution set status = 'sent', sent_at = coalesce(sent_at, now()), provider_ref = coalesce(${ref.providerRef ?? null}, provider_ref), provider_url = coalesce(${ref.providerUrl ?? null}, provider_url), status_reason = ${`Reconciled by ${how}: it was sent.`}, updated_at = now() where id = ${d.id} and status = 'ambiguous' returning id`),
        )
      : rowsOf(
          await db.execute(sql`update content_distribution set status = 'retry', next_attempt_at = now(), status_reason = ${`Reconciled by ${how}: it was not sent; it may be retried.`}, updated_at = now() where id = ${d.id} and status = 'ambiguous' and approved_digest = digest returning id`),
        );
  if (!rows.length) return false;
  await receipt(db, d, outcome === "sent" ? "reconciled_sent" : "reconciled_not_sent", actor.label, { key, providerRef: ref.providerRef ?? null, providerUrl: ref.providerUrl ?? null, detail: { how } });
  await audit(actor, "distribution.reconciled", d.id, { channel: d.channel, outcome, how }, { db, severity: "notice" });
  return true;
}

/** A person's or a lookup's answer to an ambiguous send. "not_sent" allows a retry; "sent" closes it. */
export async function reconcileDelivery(db: Db, who: Who, id: string, input: { outcome?: "sent" | "not_sent"; providerUrl?: string; useLookup?: boolean }, deps: { adapters?: Partial<Record<DistChannel, ChannelAdapter>>; enqueueJob?: typeof enqueue } = {}): Promise<Delivery> {
  requireAdmin(who, "reconcile a delivery");
  const d = await getRow(db, id);
  if (!d) throw new DistributionError("No such delivery.", 404);
  if (d.status !== "ambiguous") throw new DistributionError("Only a delivery whose outcome is unknown needs reconciling.", 409);
  const [k] = rowsOf<{ k: string }>(await db.execute(sql`select idempotency_key as k from content_distribution where id = ${id}`));
  if (input.useLookup) {
    const a = deps.adapters?.[d.channel];
    if (!a?.lookup) throw new DistributionError(`${CHANNEL_SPECS[d.channel].label} offers no lookup: check the account yourself and say whether it was sent.`, 409);
    if (!(await reconcileWithLookup(db, d, k!.k, a, who))) throw new DistributionError("The provider could not say whether it was sent: check the account yourself.", 409);
  } else {
    if (!input.outcome) throw new DistributionError("Say whether it was sent.", 400);
    let url: string | null = null;
    if (input.providerUrl?.trim()) {
      try {
        const u = new URL(input.providerUrl.trim());
        if (u.protocol !== "https:") throw new Error();
        url = u.toString();
      } catch {
        throw new DistributionError("The post's address must be an https URL.", 400);
      }
    }
    await applyReconcile(db, d, k!.k, input.outcome, who, { providerUrl: url }, "a person");
  }
  const after = (await getRow(db, id))!;
  if (after.status === "retry") await (deps.enqueueJob ?? enqueue)(DISTRIBUTION_JOB, { deliveryId: id }, { dedupeKey: `${DISTRIBUTION_JOB}:${id}:reconciled:${Date.now()}`, maxAttempts: 3 }).catch(() => {});
  return after;
}

/** After a credential is renewed: parked deliveries of this channel only go back to the queue. */
export async function resumeChannel(db: Db, who: Who, channel: DistChannel, deps: { env?: Env; enqueueJob?: typeof enqueue } = {}): Promise<{ resumed: number }> {
  requireAdmin(who, "resume a channel");
  const state = distributionConfig(await runtimeEnv(deps.env)).channels[channel];
  if (!state.available) throw new DistributionError(`${CHANNEL_SPECS[channel].label} is still disabled: ${state.why}`, 409);
  const rows = rowsOf<{ id: string; post_id: string }>(
    await db.execute(sql`update content_distribution set status = 'retry', next_attempt_at = now(), status_reason = 'Resumed by an admin.', updated_at = now() where channel = ${channel} and status = 'parked' and account = ${state.account} and approved_digest = digest returning id, post_id`),
  );
  for (const r of rows) await receipt(db, { id: r.id, postId: r.post_id, channel }, "resumed", who.label);
  if (rows.length) {
    await audit(who, "distribution.resumed", channel, { count: rows.length }, { db, severity: "notice" });
    await (deps.enqueueJob ?? enqueue)(DISTRIBUTION_JOB, {}, { dedupeKey: `${DISTRIBUTION_JOB}:resume:${channel}:${Date.now()}`, maxAttempts: 3 }).catch(() => {});
  }
  return { resumed: rows.length };
}

/** Cancel deliveries that have not been sent. A sending or ambiguous one may have gone out: it is flagged instead. */
export async function cancelDeliveries(db: Db, who: Who, ids: string[], why: string): Promise<{ cancelled: number }> {
  requireAdmin(who, "cancel a distribution");
  const rows = rowsOf<{ id: string; post_id: string; channel: DistChannel }>(
    await db.execute(sql`update content_distribution set status = 'cancelled', status_reason = ${why.slice(0, 300)}, next_attempt_at = null, updated_at = now() where id = any(${list(ids)}::uuid[]) and status in ('draft', 'approved', 'retry', 'parked') returning id, post_id, channel`),
  );
  for (const r of rows) await receipt(db, { id: r.id, postId: r.post_id, channel: r.channel }, "cancelled", who.label, { detail: { reason: why.slice(0, 300) } });
  if (rows.length) await audit(who, "distribution.cancelled", undefined, { count: rows.length, ids: rows.map((r) => r.id), why: why.slice(0, 300) }, { db, severity: "notice" });
  return { cancelled: rows.length };
}

/**
 * Rollback: pause dispatch, cancel every unsent delivery, keep every receipt, and flag what already went out (or may
 * have: ambiguous, sending) for a person's follow-up. Nothing is deleted at a provider and nothing is reposted.
 */
export async function rollbackDistribution(db: Db, who: Who, why: string): Promise<{ paused: boolean; cancelled: number; flagged: number }> {
  requireAdmin(who, "roll back distribution");
  await saveDistributionSettings(db, who, { paused: true });
  const open = rowsOf<{ id: string }>(await db.execute(sql`select id from content_distribution where status in ('draft', 'approved', 'retry', 'parked')`));
  const { cancelled } = open.length ? await cancelDeliveries(db, who, open.map((r) => r.id), `Rollback: ${why}`) : { cancelled: 0 };
  const note = `Rollback on ${new Date().toISOString().slice(0, 10)}: ${why}`.slice(0, 300);
  const flagged = rowsOf<{ id: string; post_id: string; channel: DistChannel }>(
    await db.execute(sql`update content_distribution set follow_up_required = true, follow_up_note = ${note}, updated_at = now() where status in ('sent', 'ambiguous', 'sending') and follow_up_required = false returning id, post_id, channel`),
  );
  for (const r of flagged) await receipt(db, { id: r.id, postId: r.post_id, channel: r.channel }, "follow_up", who.label, { detail: { note } });
  await audit(who, "distribution.rollback", undefined, { cancelled, flagged: flagged.length, why: why.slice(0, 300) }, { db, severity: "warning" });
  return { paused: true, cancelled, flagged: flagged.length };
}

/** A person handled the follow-up of a sent delivery (the flag is cleared; the receipt stays). */
export async function closeFollowUp(db: Db, who: Who, id: string, note: string): Promise<void> {
  requireAdmin(who, "close a follow-up");
  const [r] = rowsOf<{ id: string; post_id: string; channel: DistChannel }>(
    await db.execute(sql`update content_distribution set follow_up_required = false, follow_up_note = ${`Done: ${note}`.slice(0, 300)}, updated_at = now() where id = ${id} and follow_up_required returning id, post_id, channel`),
  );
  if (!r) throw new DistributionError("Nothing to follow up on this delivery.", 409);
  await receipt(db, { id: r.id, postId: r.post_id, channel: r.channel }, "follow_up_done", who.label, { detail: { note: note.slice(0, 300) } });
  await audit(who, "distribution.follow_up_done", id, { note: note.slice(0, 300) }, { db });
}

// --- Reading -------------------------------------------------------------------------------------------------------

export async function listDeliveries(db: Db, opts: { postId?: string; limit?: number } = {}): Promise<Delivery[]> {
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select * from content_distribution ${opts.postId ? sql`where post_id = ${opts.postId}` : sql``} order by created_at desc limit ${Math.min(500, opts.limit ?? 100)}`),
  );
  return rows.map(toDelivery);
}

export type ReceiptRow = { deliveryId: string; channel: string; event: string; httpStatus: number | null; providerRef: string | null; providerUrl: string | null; detail: Record<string, unknown>; actor: string; at: string };

export async function listReceipts(db: Db, opts: { deliveryId?: string; postId?: string; limit?: number } = {}): Promise<ReceiptRow[]> {
  const where = opts.deliveryId ? sql`where delivery_id = ${opts.deliveryId}` : opts.postId ? sql`where post_id = ${opts.postId}` : sql``;
  return rowsOf<Record<string, unknown>>(await db.execute(sql`select * from content_distribution_receipt ${where} order by created_at desc, id limit ${Math.min(1000, opts.limit ?? 200)}`)).map((r) => ({
    deliveryId: String(r.delivery_id),
    channel: String(r.channel),
    event: String(r.event),
    httpStatus: r.http_status === null || r.http_status === undefined ? null : Number(r.http_status),
    providerRef: (r.provider_ref as string | null) ?? null,
    providerUrl: (r.provider_url as string | null) ?? null,
    detail: (typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail) as Record<string, unknown>,
    actor: String(r.actor),
    at: iso(r.created_at)!,
  }));
}

/** The queue job (registered in queue-flows.ts): dispatch with the real adapters, which config.ts keeps off unless configured. */
export async function distributionJobHandler(payload: Record<string, unknown>): Promise<void> {
  const { getDb } = await import("@/db");
  const { effectiveEnv } = await import("../runtime-settings");
  const { liveAdapters } = await import("./adapters");
  const { site } = await import("@/config/site");
  const env = await effectiveEnv();
  const db = await getDb();
  await processDistribution(db, { env, adapters: liveAdapters(env), siteName: site.name, onlyId: typeof payload.deliveryId === "string" ? payload.deliveryId : undefined });
}
