import { createHash } from "node:crypto";
import { CHANNELS as PROMO_CHANNELS, checkDraft } from "../seo-intel/promotion/channels";
import type { DistChannel } from "./config";

/**
 * KAN-224 (D-429): the five distribution channels and the preview of one article for one of them. Pure: no database,
 * no network. A preview is built only from the article's approved, published revision (store.ts loads it): its
 * canonical link with campaign parameters, text cut to the channel's limit, channel-safe media with its alternative
 * text, and the checks a reviewer reads. The digest binds an approval to the exact content, audience, account and
 * schedule: any change makes a new digest, and an approval of the old one no longer counts.
 *
 * LinkedIn and X reuse the promotion channels' limits and guidance (seo-intel/promotion/channels.ts, which only drafts
 * posts a person posts by hand). The promotion "newsletter" is a submission blurb for someone else's newsletter; here
 * it is the site's own Mailchimp audience (D-187).
 */
export type ChannelSpec = {
  id: DistChannel;
  label: string;
  /** Upper bound for the body, in characters. */
  maxChars: number;
  hasTitle: boolean;
  /** The link goes in the body (false: the provider takes it separately, e.g. LinkedIn's article card). */
  linkInBody: boolean;
  /** utm_medium for this channel. */
  medium: string;
  /** Audiences an approval can name. */
  audiences: readonly string[];
  /** Images the channel takes (lower-case extensions); none: the channel carries no image. */
  imageTypes: readonly string[];
  /** Sends something outside the site (RSS does not: the feed lists the article by itself). */
  external: boolean;
};

export const CHANNEL_SPECS: Record<DistChannel, ChannelSpec> = {
  linkedin: { id: "linkedin", label: "LinkedIn", maxChars: PROMO_CHANNELS.linkedin.maxChars, hasTitle: false, linkInBody: false, medium: "social", audiences: ["public", "connections"], imageTypes: ["jpg", "jpeg", "png", "gif"], external: true },
  x: { id: "x", label: "X", maxChars: PROMO_CHANNELS.x.maxChars, hasTitle: false, linkInBody: true, medium: "social", audiences: ["public"], imageTypes: ["jpg", "jpeg", "png", "gif", "webp"], external: true },
  newsletter: { id: "newsletter", label: "Newsletter", maxChars: 2000, hasTitle: true, linkInBody: true, medium: "email", audiences: ["subscribers"], imageTypes: ["jpg", "jpeg", "png", "gif"], external: true },
  rss: { id: "rss", label: "RSS feed", maxChars: 1000, hasTitle: true, linkInBody: false, medium: "rss", audiences: ["feed"], imageTypes: [], external: false },
  github: { id: "github", label: "GitHub cross-link", maxChars: 1500, hasTitle: false, linkInBody: true, medium: "referral", audiences: [], imageTypes: [], external: true },
};

/** A GitHub cross-link's audience is the issue or discussion it is posted on: "issue:<number>". */
export const GITHUB_AUDIENCE = /^issue:[1-9]\d{0,8}$/;

export function audienceAllowed(channel: DistChannel, audience: string): boolean {
  if (channel === "github") return GITHUB_AUDIENCE.test(audience);
  return CHANNEL_SPECS[channel].audiences.includes(audience);
}

/** The approved revision of an article, as store.ts loads it. */
export type SourceRevision = {
  postId: string;
  version: number;
  /** editorial_content_hash(post): what an editorial approval is bound to (migration 0078). */
  contentHash: string;
  collection: string;
  slug: string;
  title: string;
  description: string;
  socialTitle: string | null;
  socialDescription: string | null;
  canonicalUrl: string | null;
  image: { src: string; alt: string } | null;
};

export type Media = { url: string; alt: string; type: string };
export type Campaign = { utm_source: string; utm_medium: string; utm_campaign: string; utm_id: string };

export type Preview = {
  channel: DistChannel;
  audience: string;
  account: string;
  scheduleAt: string;
  title: string | null;
  body: string;
  /** Canonical article URL with the campaign parameters. */
  link: string;
  canonical: string;
  campaign: Campaign;
  media: Media | null;
  /** Sentences for the reviewer; `blocking` ones stop an approval. */
  checks: { text: string; blocking: boolean }[];
};

const extOf = (u: URL) => (u.pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1] ?? "").toLowerCase();
const sameHost = (a: string, b: string) => a.replace(/^www\./, "") === b.replace(/^www\./, "");

/** The article's own canonical URL on this site, or null when its canonical points to another site. */
export function canonicalOf(src: Pick<SourceRevision, "collection" | "slug" | "canonicalUrl">, origin: URL): string | null {
  const own = new URL(`/${src.collection}/${src.slug}`, origin).toString();
  if (!src.canonicalUrl?.trim()) return own;
  try {
    const c = new URL(src.canonicalUrl.trim(), origin);
    if (c.protocol !== "https:" || !sameHost(c.hostname, origin.hostname)) return null;
    c.hash = "";
    c.search = "";
    return c.toString();
  } catch {
    return null;
  }
}

/** The canonical URL tagged for this delivery: utm_source = channel, utm_medium, utm_campaign = the article slug, utm_id = the delivery. */
export function campaignLink(canonical: string, channel: DistChannel, slug: string, deliveryId: string): { link: string; campaign: Campaign } {
  const campaign: Campaign = { utm_source: channel, utm_medium: CHANNEL_SPECS[channel].medium, utm_campaign: `dist-${slug}`.slice(0, 80), utm_id: deliveryId.slice(0, 8) };
  const u = new URL(canonical);
  for (const [k, v] of Object.entries(campaign)) u.searchParams.set(k, v);
  return { link: u.toString(), campaign };
}

/**
 * Channel-safe media: an https image on this site (or a host in `mediaHosts`), of a type the channel takes, with
 * alternative text. An SVG, a foreign or http image, or an image without alt text is left out (or, without alt text,
 * reported so the reviewer adds it).
 */
export function safeMedia(channel: DistChannel, image: SourceRevision["image"], origin: URL, mediaHosts: string[] = []): { media: Media | null; checks: Preview["checks"] } {
  const spec = CHANNEL_SPECS[channel];
  if (!image || !spec.imageTypes.length) return { media: null, checks: [] };
  let u: URL;
  try {
    u = new URL(image.src, origin);
  } catch {
    return { media: null, checks: [{ text: "The article's image address is not valid: no image is attached.", blocking: false }] };
  }
  const hostOk = sameHost(u.hostname, origin.hostname) || mediaHosts.some((h) => sameHost(u.hostname, h));
  if (u.protocol !== "https:" || !hostOk) return { media: null, checks: [{ text: "The article's image is not served over https from this site: no image is attached.", blocking: false }] };
  const type = extOf(u);
  if (!spec.imageTypes.includes(type)) return { media: null, checks: [{ text: `${spec.label} does not take .${type || "unknown"} images: no image is attached.`, blocking: false }] };
  const alt = image.alt.trim();
  if (!alt) return { media: { url: u.toString(), alt: "", type }, checks: [{ text: "The image has no alternative text: add it before approving.", blocking: true }] };
  return { media: { url: u.toString(), alt: alt.slice(0, 1000), type }, checks: [] };
}

/** Cut text to `max` characters on a word boundary, with an ellipsis. */
export function fit(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, Math.max(0, max - 1));
  const word = cut.lastIndexOf(" ");
  return `${(word > max / 2 ? cut.slice(0, word) : cut).trimEnd()}…`;
}

/** The default text for a channel, from the approved revision only (title and description, or their social versions). */
export function defaultText(channel: DistChannel, src: SourceRevision, link: string): { title: string | null; body: string } {
  const spec = CHANNEL_SPECS[channel];
  const title = (src.socialTitle?.trim() || src.title).trim();
  const desc = (src.socialDescription?.trim() || src.description).trim();
  if (channel === "x") return { title: null, body: `${fit(title, spec.maxChars - link.length - 2)}\n\n${link}` };
  if (channel === "linkedin") return { title: null, body: fit(`${title}\n\n${desc}`, spec.maxChars) };
  if (channel === "github") return { title: null, body: fit(`Write-up: ${title}. ${desc}`, spec.maxChars - link.length - 2) + `\n\n${link}` };
  if (channel === "rss") return { title, body: fit(desc, spec.maxChars) };
  return { title: fit(title, 150), body: `${fit(desc, spec.maxChars - link.length - 2)}\n\n${link}` };
}

/** The checks a reviewer reads (length, links, title), reusing the promotion draft checks where the channel exists there. */
export function textChecks(channel: DistChannel, text: { title: string | null; body: string }, link: string, origin: URL): Preview["checks"] {
  const spec = CHANNEL_SPECS[channel];
  const out: Preview["checks"] = [];
  if (channel === "linkedin" || channel === "x") for (const f of checkDraft(channel, { title: text.title, body: text.body }, link, origin)) out.push({ text: f, blocking: /characters|missing/.test(f) });
  else {
    if (text.body.length > spec.maxChars) out.push({ text: `${text.body.length} characters: ${spec.label} takes at most ${spec.maxChars}.`, blocking: true });
    if (spec.linkInBody && !text.body.includes(link.split("?")[0]!)) out.push({ text: "The article link is missing from the text.", blocking: true });
  }
  if (spec.hasTitle && !text.title?.trim()) out.push({ text: "No title.", blocking: true });
  if (!text.body.trim()) out.push({ text: "No text.", blocking: true });
  return out;
}

/** Canonical JSON (sorted keys) so the same content always gives the same digest. */
function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

/**
 * What an approval is bound to: the source revision (version and editorial content hash), the exact text, link,
 * media and alternative text, the audience, the account and the schedule.
 */
export function deliveryDigest(d: { postId: string; postVersion: number; sourceHash: string; channel: string; audience: string; account: string; scheduleAt: string; title: string | null; body: string; link: string; media: Media | null }): string {
  return createHash("sha256")
    .update(canonicalJson({ ...d, scheduleAt: new Date(d.scheduleAt).toISOString() }))
    .digest("hex");
}

/** The key a provider call carries: one per delivery and approved digest, so a duplicate event can never send twice. */
export const idempotencyKey = (deliveryId: string, approvedDigest: string) => createHash("sha256").update(`${deliveryId}:${approvedDigest}`).digest("hex").slice(0, 40);
