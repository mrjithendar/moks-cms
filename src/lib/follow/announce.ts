import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { absoluteUrl, site } from "@/config/site";
import { PermanentJobError } from "../jobs";
import { log } from "../log";
import { ANNOUNCE_MAX_AGE_MS, mailchimpConfig, newsletterSettings, webPushSettings } from "./config";

/**
 * Announcing a new post (D-187): when a blog or news post goes live for the first time (published now, or a scheduled
 * post whose time came, through the editor, the scheduler or the editorial calendar), the newsletter campaign and the
 * browser notification are prepared in a background job, so publishing never waits on Mailchimp or a push service.
 *
 * Once per post, ever (post_announcement's primary key): unpublishing and publishing again, or editing a live post,
 * announces nothing. A post whose publication date is more than 48 hours old when it goes live (restored from the
 * trash, imported, re-dated) is not announced. Posts that only reach the site through the content repository's image,
 * without being published in Admin → Posts, are not seen here.
 */

export const ANNOUNCE_JOB = "post_announce";
const COLLECTIONS = new Set(["blog", "news"]);

type PostRow = typeof schema.post.$inferSelect;

const liveAt = (row: PostRow | null, now: number) => !!row && row.status === "published" && !!row.publishedAt && row.publishedAt.getTime() <= now && !row.deletedAt;

/** Whether this change takes the post live for readers (it was not live before). Pure. */
export function goesLive(before: PostRow | null, after: PostRow | null, now = Date.now()): after is PostRow {
  return !!after && liveAt(after, now) && !liveAt(before, now);
}

/** Whether a post that just went live is one to announce. Pure. */
export function announceable(row: PostRow, now = Date.now()): boolean {
  return COLLECTIONS.has(row.collection) && !row.noindex && !!row.publishedAt && now - row.publishedAt.getTime() <= ANNOUNCE_MAX_AGE_MS;
}

/**
 * Called after every committed post change (lib/posts.ts afterChange). Records the announcement and queues its job the
 * first time a post goes live; does nothing otherwise. When neither channel is on, the post is recorded as skipped, so
 * switching a channel on later never announces old posts. Never throws.
 */
export async function queueAnnouncement(before: PostRow | null, after: PostRow | null, now = Date.now()): Promise<boolean> {
  try {
    if (!goesLive(before, after, now) || !announceable(after, now)) return false;
    const { effectiveEnv } = await import("../runtime-settings");
    const env = await effectiveEnv();
    const email = !!mailchimpConfig(env) && newsletterSettings(env, site.name).campaigns !== "off";
    const push = webPushSettings(env).enabled;
    const db = await getDb();
    const inserted = await db
      .insert(schema.postAnnouncement)
      .values({ postId: after.id, status: email || push ? "pending" : "skipped" })
      .onConflictDoNothing()
      .returning({ postId: schema.postAnnouncement.postId });
    if (!inserted.length || !(email || push)) return false;
    const { enqueue } = await import("../jobs");
    await enqueue(ANNOUNCE_JOB, { postId: after.id }, { dedupeKey: `${ANNOUNCE_JOB}:${after.id}`, maxAttempts: 6 });
    return true;
  } catch (error) {
    log.warn("could not queue the new-post announcement", { operation: "post_announce", err: error });
    return false;
  }
}

const absolute = (src: string | undefined | null) => (!src ? null : /^https:\/\//.test(src) ? src : src.startsWith("/") ? absoluteUrl(src) : null);

/** The job: the Mailchimp campaign (a draft, or sent) and the browser notification, each recorded on its own. */
export async function announcePostHandler(payload: Record<string, unknown>): Promise<void> {
  const postId = String(payload.postId ?? "");
  const db = await getDb();
  const [ann] = await db.select().from(schema.postAnnouncement).where(eq(schema.postAnnouncement.postId, postId));
  if (!ann || ann.status !== "pending") return;
  const [post] = await db.select().from(schema.post).where(eq(schema.post.id, postId));
  if (!post || !liveAt(post, Date.now())) {
    await db.update(schema.postAnnouncement).set({ status: "skipped", doneAt: new Date() }).where(eq(schema.postAnnouncement.postId, postId));
    return;
  }

  const { effectiveEnv } = await import("../runtime-settings");
  const env = await effectiveEnv({ fresh: true });
  const url = absoluteUrl(`/${post.collection}/${post.slug}`);
  const title = post.socialTitle || post.title;
  const description = post.socialDescription || post.description;
  let retry: Error | null = null;

  // Email: a Mailchimp campaign to the whole audience.
  const mc = mailchimpConfig(env);
  const news = newsletterSettings(env, site.name);
  if (!ann.emailStatus || ann.emailStatus === "failed-retry") {
    let emailStatus = "off";
    let emailError: string | null = null;
    let campaignId = ann.emailCampaignId;
    let webId = ann.emailWebId;
    if (mc && news.campaigns !== "off") {
      const mailchimp = await import("./mailchimp");
      try {
        if (!news.replyTo) throw new mailchimp.MailchimpError("Set a reply-to address in Settings → Email & notifications → Newsletter.", 400, "No reply-to");
        if (!campaignId) {
          const c = await mailchimp.createCampaign(mc, { title: `${site.name}: ${post.title}`, subject: title, previewText: description, fromName: news.fromName, replyTo: news.replyTo });
          campaignId = c.id;
          webId = c.webId === null ? null : String(c.webId);
          // Kept at once, so a retry fills this campaign instead of creating a second one.
          await db.update(schema.postAnnouncement).set({ emailCampaignId: campaignId, emailWebId: webId }).where(eq(schema.postAnnouncement.postId, postId));
        }
        await mailchimp.setCampaignContent(mc, campaignId, mailchimp.campaignHtml({ siteName: site.name, title, description, url, imageUrl: absolute(post.socialImage?.src ?? post.featuredImage?.src) }));
        if (news.campaigns === "send") await mailchimp.sendCampaign(mc, campaignId);
        emailStatus = news.campaigns === "send" ? "sent" : "draft";
      } catch (error) {
        const permanent = error instanceof mailchimp.MailchimpError && error.permanent;
        emailError = (error instanceof Error ? error.message : String(error)).slice(0, 300);
        emailStatus = permanent ? "failed" : "failed-retry";
        if (!permanent) retry = error instanceof Error ? error : new Error(emailError);
        log.warn("newsletter campaign not prepared", { operation: "post_announce", permanent, err: emailError });
      }
    }
    await db.update(schema.postAnnouncement).set({ emailStatus, emailError }).where(eq(schema.postAnnouncement.postId, postId));
  }

  // Browser notifications.
  if (!ann.pushStatus) {
    const push = webPushSettings(env);
    let set: Partial<typeof schema.postAnnouncement.$inferInsert> = { pushStatus: "off" };
    if (push.enabled) {
      const { sendToAll, vapidKeys } = await import("../web-push/service");
      try {
        const keys = await vapidKeys(push);
        const r = await sendToAll(
          { title, body: description, url, icon: absoluteUrl("/icon-192.png"), tag: `post-${post.id}` },
          { keys, subject: push.subject || `mailto:${news.replyTo || `admin@${new URL(absoluteUrl("/")).hostname}`}` },
        );
        set = { pushStatus: "sent", pushSent: r.sent, pushRemoved: r.removed, pushFailed: r.failed };
      } catch (error) {
        set = { pushStatus: "failed" };
        log.warn("browser notifications not sent", { operation: "post_announce", err: error });
      }
    }
    await db.update(schema.postAnnouncement).set(set).where(eq(schema.postAnnouncement.postId, postId));
  }

  if (retry) throw retry;
  await db.update(schema.postAnnouncement).set({ status: "done", doneAt: new Date() }).where(eq(schema.postAnnouncement.postId, postId));
}

/** For the job runner: a missing post id can never succeed. */
export const announceJobHandler = async (payload: Record<string, unknown>) => {
  if (typeof payload.postId !== "string" || !payload.postId) throw new PermanentJobError("post_announce without a post id");
  await announcePostHandler(payload);
};
