import { createHash } from "node:crypto";
import type { MailchimpConfig } from "./config";

/**
 * The few Mailchimp Marketing API v3 calls the site makes (D-187): add a reader to the audience with Mailchimp's own
 * double opt-in, read the audience's name and size, and prepare (and, when the admin chose it, send) a campaign for a
 * new post. Readers' addresses are never stored by the site: they go to Mailchimp and nowhere else, and they are never
 * logged. Errors carry Mailchimp's problem title and HTTP status, never the key or the address.
 *
 * https://mailchimp.com/developer/marketing/api/
 */

export class MailchimpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly title: string,
  ) {
    super(message);
  }
  /** A 4xx other than 429: retrying the same request will not help. */
  get permanent() {
    return this.status >= 400 && this.status < 500 && this.status !== 429;
  }
}

type Fetch = typeof fetch;
type Problem = { title?: string; detail?: string; status?: number };

async function call<T>(cfg: MailchimpConfig, method: string, path: string, body: unknown, fetchImpl: Fetch = fetch): Promise<T> {
  const res = await fetchImpl(`https://${cfg.dataCenter}.api.mailchimp.com/3.0${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`moks-cms:${cfg.apiKey}`).toString("base64")}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => ({}))) as T & Problem;
  if (!res.ok) {
    const title = typeof json.title === "string" ? json.title.slice(0, 80) : `HTTP ${res.status}`;
    throw new MailchimpError(`Mailchimp: ${title} (HTTP ${res.status})`, res.status, title);
  }
  return json;
}

/** Mailchimp's member id: the MD5 of the lower-case address. */
export const memberHash = (email: string) => createHash("md5").update(email.trim().toLowerCase()).digest("hex");

export type SignupOutcome = "pending" | "already" | "invalid";

/**
 * Add an address to the audience as `pending`: Mailchimp emails the reader a confirmation link, and only a confirmed
 * address receives campaigns. An address already on the list stays as it is (subscribed, pending), except one that
 * unsubscribed earlier and signs up again, which is asked to confirm again. A cleaned (bounced) or compliance-blocked
 * address is left to Mailchimp. The caller shows the reader the same message whatever happened, so the form does not
 * reveal who is subscribed.
 */
export async function subscribe(cfg: MailchimpConfig, email: string, opts: { tags?: string[]; fetchImpl?: Fetch } = {}): Promise<SignupOutcome> {
  const list = encodeURIComponent(cfg.audienceId);
  email = email.trim();
  try {
    await call(cfg, "POST", `/lists/${list}/members`, { email_address: email, status: "pending", ...(opts.tags?.length ? { tags: opts.tags } : {}) }, opts.fetchImpl);
    return "pending";
  } catch (error) {
    if (!(error instanceof MailchimpError) || error.status !== 400) throw error;
    if (error.title === "Invalid Resource" || error.title === "Forgotten Email Not Subscribed") return "invalid";
    if (error.title !== "Member Exists") throw error;
  }
  const path = `/lists/${list}/members/${memberHash(email)}`;
  const member = await call<{ status?: string }>(cfg, "GET", `${path}?fields=status`, undefined, opts.fetchImpl);
  if (member.status === "unsubscribed") await call(cfg, "PATCH", path, { status: "pending" }, opts.fetchImpl);
  return "already";
}

/** The audience's name and number of subscribed members, for the admin's settings page (no address is read). */
export async function audienceInfo(cfg: MailchimpConfig, fetchImpl?: Fetch): Promise<{ name: string; members: number }> {
  const r = await call<{ name?: string; stats?: { member_count?: number } }>(cfg, "GET", `/lists/${encodeURIComponent(cfg.audienceId)}?fields=name,stats.member_count`, undefined, fetchImpl);
  return { name: String(r.name ?? ""), members: Number(r.stats?.member_count ?? 0) };
}

export type CampaignInput = { title: string; subject: string; previewText: string; fromName: string; replyTo: string; html: string };
export type Campaign = { id: string; webId: number | null };

/**
 * Create a regular campaign to the whole audience, or (KAN-224, D-429) to one saved segment of it. It is a draft until
 * `sendCampaign`.
 */
export async function createCampaign(cfg: MailchimpConfig, c: Omit<CampaignInput, "html">, fetchImpl?: Fetch, segmentId?: number): Promise<Campaign> {
  const r = await call<{ id: string; web_id?: number }>(
    cfg,
    "POST",
    "/campaigns",
    {
      type: "regular",
      recipients: { list_id: cfg.audienceId, ...(segmentId === undefined ? {} : { segment_opts: { saved_segment_id: segmentId } }) },
      settings: { subject_line: c.subject.slice(0, 150), preview_text: c.previewText.slice(0, 150), title: c.title.slice(0, 100), from_name: c.fromName.slice(0, 100), reply_to: c.replyTo },
    },
    fetchImpl,
  );
  return { id: r.id, webId: typeof r.web_id === "number" ? r.web_id : null };
}

export async function setCampaignContent(cfg: MailchimpConfig, id: string, html: string, fetchImpl?: Fetch): Promise<void> {
  await call(cfg, "PUT", `/campaigns/${encodeURIComponent(id)}/content`, { html }, fetchImpl);
}

export async function sendCampaign(cfg: MailchimpConfig, id: string, fetchImpl?: Fetch): Promise<void> {
  await call(cfg, "POST", `/campaigns/${encodeURIComponent(id)}/actions/send`, undefined, fetchImpl);
}

// --- KAN-224 (D-429): the newsletter distribution channel ------------------------------------------------------------

export type MemberStatus = "subscribed" | "unsubscribed" | "cleaned" | "pending" | "transactional" | "archived";

/**
 * The audience's members with their status, one page at a time, for the distribution channel's consent and
 * suppression filter. Addresses stay in memory for the send that asked for them: never stored, never logged.
 */
export async function listMembers(cfg: MailchimpConfig, opts: { offset?: number; count?: number; fetchImpl?: Fetch } = {}): Promise<{ members: { email: string; status: MemberStatus }[]; total: number }> {
  const q = new URLSearchParams({ fields: "members.email_address,members.status,total_items", count: String(opts.count ?? 1000), offset: String(opts.offset ?? 0) });
  const r = await call<{ members?: { email_address?: string; status?: string }[]; total_items?: number }>(cfg, "GET", `/lists/${encodeURIComponent(cfg.audienceId)}/members?${q}`, undefined, opts.fetchImpl);
  return { members: (r.members ?? []).filter((m) => m.email_address).map((m) => ({ email: String(m.email_address), status: String(m.status ?? "pending") as MemberStatus })), total: Number(r.total_items ?? 0) };
}

/** A static segment holding exactly these addresses (members already in the audience), for one campaign. */
export async function createStaticSegment(cfg: MailchimpConfig, name: string, emails: string[], fetchImpl?: Fetch): Promise<number> {
  const r = await call<{ id: number }>(cfg, "POST", `/lists/${encodeURIComponent(cfg.audienceId)}/segments`, { name: name.slice(0, 100), static_segment: emails }, fetchImpl);
  return Number(r.id);
}

/** The newest campaigns whose title contains `marker`, with their status (save, paused, schedule, sending, sent). */
export async function findCampaigns(cfg: MailchimpConfig, marker: string, fetchImpl?: Fetch): Promise<{ id: string; webId: number | null; status: string; title: string }[]> {
  const q = new URLSearchParams({ fields: "campaigns.id,campaigns.web_id,campaigns.status,campaigns.settings.title", count: "100", sort_field: "create_time", sort_dir: "DESC" });
  const r = await call<{ campaigns?: { id: string; web_id?: number; status?: string; settings?: { title?: string } }[] }>(cfg, "GET", `/campaigns?${q}`, undefined, fetchImpl);
  return (r.campaigns ?? [])
    .filter((c) => String(c.settings?.title ?? "").includes(marker))
    .map((c) => ({ id: c.id, webId: typeof c.web_id === "number" ? c.web_id : null, status: String(c.status ?? ""), title: String(c.settings?.title ?? "") }));
}

/** Where an admin opens a campaign in Mailchimp (the web id, not the API id). */
export const campaignUrl = (cfg: Pick<MailchimpConfig, "dataCenter">, webId: number | string) => `https://${cfg.dataCenter}.admin.mailchimp.com/campaigns/edit?id=${encodeURIComponent(String(webId))}`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * The email for a new post: the title, the description and a link to read it on the site (the article itself stays on
 * the site). Mailchimp's merge tags add the unsubscribe link and the account's postal address, which every campaign
 * needs.
 */
export function campaignHtml(p: { siteName: string; title: string; description: string; url: string; imageUrl?: string | null }): string {
  const image = p.imageUrl ? `<p style="margin:0 0 20px"><a href="${esc(p.url)}"><img src="${esc(p.imageUrl)}" alt="" width="560" style="max-width:100%;height:auto;border-radius:8px"></a></p>` : "";
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f6f7f9">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827">
<tr><td style="padding:28px 28px 8px;font-size:13px;color:#6b7280">New on ${esc(p.siteName)}</td></tr>
<tr><td style="padding:0 28px 28px">
<h1 style="margin:0 0 12px;font-size:24px;line-height:1.3"><a href="${esc(p.url)}" style="color:#111827;text-decoration:none">${esc(p.title)}</a></h1>
${image}<p style="margin:0 0 24px;font-size:16px;line-height:1.6;color:#374151">${esc(p.description)}</p>
<p style="margin:0"><a href="${esc(p.url)}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">Read the article</a></p>
</td></tr></table>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:12px;color:#6b7280;margin:20px 0 0">You are receiving this because you subscribed on ${esc(p.siteName)}. <a href="*|UNSUB|*" style="color:#6b7280">Unsubscribe</a><br>*|LIST:ADDRESSLINE|*</p>
</td></tr></table></body></html>`;
}
