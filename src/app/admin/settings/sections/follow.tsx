import { desc, eq } from "drizzle-orm";
import { RuntimeSettings } from "@/components/admin/RuntimeSettings";
import { SeeAlso } from "@/components/admin/SettingsParts";
import { Card, Stat } from "@/components/admin/ui";
import { site } from "@/config/site";
import { getDb, schema } from "@/db";
import { mailchimpConfig, newsletterSettings } from "@/lib/follow/config";
import { settingsHref } from "@/lib/settings-areas";

/**
 * Newsletter and browser notifications (D-187): Settings → Integrations → Mailchimp, and Email & notifications →
 * Newsletter and → Browser notifications. Each is its runtime-settings group, plus what the site knows now (read only,
 * no address is ever shown).
 */

async function env() {
  const { effectiveEnv } = await import("@/lib/runtime-settings");
  return effectiveEnv();
}

/** Integrations → Mailchimp: the key and audience, and the audience's name and size when the key works. */
export async function MailchimpSection() {
  const cfg = mailchimpConfig(await env());
  let audience: { name: string; members: number } | null = null;
  let error: string | null = null;
  if (cfg) {
    const { audienceInfo } = await import("@/lib/follow/mailchimp");
    audience = await audienceInfo(cfg).catch((e: Error) => {
      error = e.message;
      return null;
    });
  }
  return (
    <>
      {await RuntimeSettings({ ids: ["mailchimp"], layout: "section" })}
      <Card>
        <h3 className="font-semibold text-fg">Connection</h3>
        <p className="mt-1 text-sm text-fg-muted">
          {!cfg
            ? "Not connected yet: save an API key and an audience ID above."
            : audience
              ? `Connected to the audience “${audience.name}” (${audience.members} subscribed).`
              : `Mailchimp did not accept the request: ${error ?? "no answer"}. Check the key and the audience ID.`}
        </p>
      </Card>
      <SeeAlso href={settingsHref("newsletter")}>Email & notifications → Newsletter: the signup box and new-post campaigns</SeeAlso>
    </>
  );
}

/** Email & notifications → Newsletter: the switches, and the last new posts' campaigns. */
export async function NewsletterSection() {
  const e = await env();
  const cfg = mailchimpConfig(e);
  const n = newsletterSettings(e, site.name);
  const db = await getDb();
  const recent = await db
    .select({ title: schema.post.title, status: schema.postAnnouncement.emailStatus, webId: schema.postAnnouncement.emailWebId, error: schema.postAnnouncement.emailError, at: schema.postAnnouncement.createdAt })
    .from(schema.postAnnouncement)
    .innerJoin(schema.post, eq(schema.post.id, schema.postAnnouncement.postId))
    .orderBy(desc(schema.postAnnouncement.createdAt))
    .limit(5);
  const { campaignUrl } = await import("@/lib/follow/mailchimp");
  return (
    <>
      {await RuntimeSettings({ ids: ["newsletter"], layout: "section" })}
      {!cfg && (
        <Card>
          <p className="text-sm text-fg-muted">Mailchimp is not connected, so the signup box stays hidden and no campaign is made.</p>
          <div className="mt-2">
            <SeeAlso href={settingsHref("mailchimp")}>Integrations → Mailchimp: connect it</SeeAlso>
          </div>
        </Card>
      )}
      {cfg && n.campaigns !== "off" && !n.replyTo && (
        <Card>
          <p className="text-sm text-fg-muted">Campaigns need a reply-to address: until one is saved, new posts get no campaign.</p>
        </Card>
      )}
      <Card>
        <h3 className="font-semibold text-fg">Latest new posts</h3>
        {recent.length === 0 ? (
          <p className="mt-1 text-sm text-fg-muted">No post has gone live since this was added.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm text-fg-muted">
            {recent.map((r) => (
              <li key={`${r.title}-${r.at.toISOString()}`}>
                <span className="text-fg">{r.title}</span>: {label(r.status)}
                {cfg && r.webId && (r.status === "draft" || r.status === "sent") && (
                  <>
                    {" "}
                    (<a className="link" href={campaignUrl(cfg, r.webId)} rel="noopener">open in Mailchimp</a>)
                  </>
                )}
                {r.error && <span> ({r.error})</span>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function label(status: string | null) {
  switch (status) {
    case "draft":
      return "draft campaign ready";
    case "sent":
      return "campaign sent";
    case "failed":
    case "failed-retry":
      return "campaign failed";
    case "off":
      return "no campaign";
    default:
      return "waiting";
  }
}

/** Email & notifications → Browser notifications: the switch and keys, and how many browsers are subscribed. */
export async function WebPushSection() {
  const { subscriberCount } = await import("@/lib/web-push/service");
  const subscribers = await subscriberCount().catch(() => null);
  return (
    <>
      {await RuntimeSettings({ ids: ["web-push"], layout: "section" })}
      <Card>
        <Stat label="Subscribed browsers" value={subscribers ?? "unknown"} hint="Each browser that allowed notifications. Removed when the reader turns them off or the browser drops them." />
      </Card>
    </>
  );
}
