import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { normalizeUrl, siteOrigin } from "../seo-intel/urls";
import { canonicalOf } from "./channels";
import { DIST_CHANNELS, isDistChannel, type DistChannel } from "./config";

/**
 * KAN-224 (D-429): what can be measured about a distributed article, and what cannot.
 *
 * - Receipts: what each provider answered (content_distribution_receipt). A receipt says a post or campaign went out,
 *   nothing about readers.
 * - Referrals and conversions: the GA4 data the site already syncs (seo_ga4_page_daily: sessions, engaged sessions
 *   and key events per landing page, day and default channel group). GA4 only counts visitors who consented and do
 *   not block it, and the site sends GA4 no query string (lib/analytics.ts cleanLocation keeps only ?page=), so the
 *   campaign parameters in distributed links never reach GA4: a visit is attributed by GA4's channel group, which it
 *   derives from the referrer. Per-delivery attribution is therefore not available from GA4; channels that share a
 *   channel group in the same window are reported together, never split.
 * - Controlled visits: `classifyVisit` says, for a visit whose URL, referrer and consent are known (a test visit made
 *   on purpose), which delivery or channel it belongs to and whether GA4 can see it. It is how the attribution rules
 *   are checked; it records nothing.
 */
export type VisitInput = { url: string; referrer?: string | null; consent: boolean };
export type DeliveryRef = { id: string; channel: DistChannel; postId: string; campaign: Record<string, string> };
export type VisitAttribution = {
  basis: "campaign" | "referrer" | "none";
  channel: DistChannel | null;
  deliveryId: string | null;
  /** GA4 records the visit (consent given). */
  ga4Visible: boolean;
  /** The GA4 default channel group the visit is expected in (our expectation, not GA4's guarantee), or null. */
  expectedGa4Group: string | null;
  note: string;
};

/** Referrer hosts per channel (a referrer names the channel, never the delivery). */
const REFERRERS: { channel: DistChannel; hosts: RegExp }[] = [
  { channel: "linkedin", hosts: /(^|\.)(linkedin\.com|lnkd\.in)$/ },
  { channel: "x", hosts: /(^|\.)(x\.com|twitter\.com|t\.co)$/ },
  { channel: "github", hosts: /(^|\.)github\.com$/ },
  { channel: "newsletter", hosts: /(^|\.)(mail\.google\.com|outlook\.live\.com|outlook\.office\.com|mail\.yahoo\.com|mailchi\.mp|list-manage\.com)$/ },
];

/** The GA4 default channel group each channel's referred visits are expected in. Several channels can share one. */
export const GA4_GROUP: Record<DistChannel, string> = { linkedin: "Organic Social", x: "Organic Social", newsletter: "Email", github: "Referral", rss: "Direct" };

export function classifyVisit(visit: VisitInput, deliveries: DeliveryRef[], origin: URL = siteOrigin()): VisitAttribution {
  let u: URL;
  try {
    u = new URL(visit.url, origin);
  } catch {
    return { basis: "none", channel: null, deliveryId: null, ga4Visible: false, expectedGa4Group: null, note: "Not a valid address." };
  }
  const own = u.hostname.replace(/^www\./, "") === origin.hostname.replace(/^www\./, "");
  if (!own) return { basis: "none", channel: null, deliveryId: null, ga4Visible: false, expectedGa4Group: null, note: "Not an address on this site." };
  const ga4Visible = visit.consent;
  const consentNote = ga4Visible ? "" : " Without analytics consent GA4 records nothing for this visit, so it is not in any report.";
  const source = u.searchParams.get("utm_source");
  const id = u.searchParams.get("utm_id");
  if (isDistChannel(source)) {
    const match = deliveries.find((d) => d.channel === source && id && d.campaign.utm_id === id);
    let refHost = "";
    try {
      refHost = visit.referrer ? new URL(visit.referrer).hostname.toLowerCase() : "";
    } catch {
      refHost = "";
    }
    const viaReferrer = REFERRERS.find((r) => r.channel === source && r.hosts.test(refHost));
    return {
      basis: "campaign",
      channel: source,
      deliveryId: match?.id ?? null,
      ga4Visible,
      expectedGa4Group: ga4Visible ? (viaReferrer ? GA4_GROUP[source] : source === "newsletter" || source === "rss" ? "Direct" : GA4_GROUP[source]) : null,
      note: `${match ? "Campaign parameters name this delivery." : "Campaign parameters name the channel but no known delivery."} GA4 never receives them (the site strips query strings), so in GA4 it counts only under its channel group.${consentNote}`,
    };
  }
  let host = "";
  try {
    host = visit.referrer ? new URL(visit.referrer).hostname.toLowerCase() : "";
  } catch {
    host = "";
  }
  const hit = REFERRERS.find((r) => r.hosts.test(host));
  if (hit) return { basis: "referrer", channel: hit.channel, deliveryId: null, ga4Visible, expectedGa4Group: ga4Visible ? GA4_GROUP[hit.channel] : null, note: `The referrer names ${hit.channel}, not which delivery.${consentNote}` };
  return {
    basis: "none",
    channel: null,
    deliveryId: null,
    ga4Visible,
    expectedGa4Group: ga4Visible ? "Direct" : null,
    note: `No campaign parameters and no known referrer: dark social (apps, email clients, copied links, feed readers) counts as Direct and cannot be attributed.${consentNote}`,
  };
}

async function deliveryRefs(db: Db, postId?: string): Promise<DeliveryRef[]> {
  return rowsOf<{ id: string; channel: DistChannel; post_id: string; campaign: unknown }>(
    await db.execute(sql`select id, channel, post_id, campaign from content_distribution ${postId ? sql`where post_id = ${postId}` : sql``}`),
  ).map((r) => ({ id: r.id, channel: r.channel, postId: r.post_id, campaign: (typeof r.campaign === "string" ? JSON.parse(r.campaign) : r.campaign) as Record<string, string> }));
}

export type ControlledVisit = VisitInput & { label?: string; expectChannel?: DistChannel | null; expectDeliveryId?: string | null };
export type ControlledResult = VisitAttribution & { label: string; expected: { channel: DistChannel | null; deliveryId: string | null } | null; matches: boolean | null };

/** Check the attribution rules against visits made on purpose (known URL, referrer and consent). Records nothing. */
export async function checkControlledVisits(db: Db, visits: ControlledVisit[], origin: URL = siteOrigin()): Promise<{ results: ControlledResult[]; matched: number; mismatched: number }> {
  const refs = await deliveryRefs(db);
  const results = visits.map((v, i): ControlledResult => {
    const a = classifyVisit(v, refs, origin);
    const expected = v.expectChannel !== undefined || v.expectDeliveryId !== undefined ? { channel: v.expectChannel ?? null, deliveryId: v.expectDeliveryId ?? null } : null;
    const matches = expected ? a.channel === expected.channel && (expected.deliveryId === null || a.deliveryId === expected.deliveryId) : null;
    return { ...a, label: v.label ?? `visit ${i + 1}`, expected, matches };
  });
  return { results, matched: results.filter((r) => r.matches === true).length, mismatched: results.filter((r) => r.matches === false).length };
}

export type AttributionReport = {
  postId: string;
  landingPage: string | null;
  window: { start: string; end: string } | null;
  receipts: { channel: DistChannel; sent: number; failed: number; ambiguous: number; pending: number; firstSentAt: string | null }[];
  /** GA4 sessions after the first send, by default channel group, for this landing page. */
  referrals: { group: string; sessions: number; engagedSessions: number; keyEvents: number; channels: DistChannel[]; shared: boolean }[];
  /** The same window length before the first send, for context only (no causation is claimed). */
  before: { sessions: number; keyEvents: number } | null;
  conversions: number;
  ga4Synced: boolean;
  limits: string[];
};

export const ATTRIBUTION_LIMITS = [
  "GA4 never receives the campaign parameters of distributed links (the site sends GA4 the path only), so visits are attributed by GA4's channel group, not by delivery.",
  "Channels that share a GA4 channel group in the same window (LinkedIn and X are both Organic Social) are reported together, never split.",
  "Dark social is not measurable: visits from apps, email clients, chats, copied links and feed readers arrive without a referrer and count as Direct.",
  "Visitors who decline analytics consent or block GA4 are not counted at all.",
  "GA4 may threshold or sample small numbers, and the daily sync runs a day or more behind.",
  "Conversions are GA4 key events on sessions that landed on the article: whatever the property marks as a key event; nothing else is recorded by the site.",
  "Newsletter and RSS receipts say a campaign went out or the article is in the feed, not that anyone opened or read it: opens and clicks stay in Mailchimp.",
];

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Receipts, GA4 referrals and conversions for one article after its first send, with the limits that apply. */
export async function attributionReport(db: Db, postId: string, opts: { origin?: URL; windowDays?: number } = {}): Promise<AttributionReport> {
  const origin = opts.origin ?? siteOrigin();
  const windowDays = opts.windowDays ?? 28;
  const counts = rowsOf<{ channel: DistChannel; status: string; n: number; first: string | null }>(
    await db.execute(sql`select channel, status, count(*)::int as n, min(sent_at)::text as first from content_distribution where post_id = ${postId} group by channel, status`),
  );
  const receipts = DIST_CHANNELS.map((c) => {
    const of = (s: string[]) => counts.filter((r) => r.channel === c && s.includes(r.status)).reduce((a, r) => a + Number(r.n), 0);
    const firsts = counts.filter((r) => r.channel === c && r.first).map((r) => new Date(r.first!).toISOString());
    return { channel: c, sent: of(["sent"]), failed: of(["failed"]), ambiguous: of(["ambiguous"]), pending: of(["draft", "approved", "retry", "parked", "sending"]), firstSentAt: firsts.sort()[0] ?? null };
  }).filter((r) => r.sent + r.failed + r.ambiguous + r.pending > 0);
  const [p] = rowsOf<{ collection: string; slug: string; canonical_url: string | null }>(await db.execute(sql`select collection, slug, canonical_url from post where id = ${postId}`));
  const canonical = p ? canonicalOf({ collection: p.collection, slug: p.slug, canonicalUrl: p.canonical_url }, origin) : null;
  const landing = canonical ? (normalizeUrl(canonical, origin)?.url ?? null) : null;
  const first = receipts.map((r) => r.firstSentAt).filter((x): x is string => !!x).sort()[0];
  const [sync] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_ga4_page_daily`));
  const base: AttributionReport = { postId, landingPage: landing, window: null, receipts, referrals: [], before: null, conversions: 0, ga4Synced: Number(sync?.n ?? 0) > 0, limits: ATTRIBUTION_LIMITS };
  if (!landing || !first) return base;
  const start = new Date(`${first.slice(0, 10)}T00:00:00Z`);
  const end = new Date(start.getTime() + (windowDays - 1) * 86_400_000);
  const beforeStart = new Date(start.getTime() - windowDays * 86_400_000);
  const beforeEnd = new Date(start.getTime() - 86_400_000);
  const rows = rowsOf<{ g: string; s: number; e: number; k: number }>(
    await db.execute(sql`
      select channel_group as g, sum(sessions)::float8 as s, sum(engaged_sessions)::float8 as e, sum(key_events)::float8 as k
      from seo_ga4_page_daily where landing_page = ${landing} and date between ${day(start)} and ${day(end)} group by channel_group order by 2 desc`),
  );
  const [b] = rowsOf<{ s: number | null; k: number | null }>(
    await db.execute(sql`select sum(sessions)::float8 as s, sum(key_events)::float8 as k from seo_ga4_page_daily where landing_page = ${landing} and date between ${day(beforeStart)} and ${day(beforeEnd)}`),
  );
  const delivered = receipts.filter((r) => r.sent > 0).map((r) => r.channel);
  const referrals = rows.map((r) => {
    const channels = delivered.filter((c) => GA4_GROUP[c] === r.g);
    return { group: r.g, sessions: Number(r.s), engagedSessions: Number(r.e), keyEvents: Number(r.k), channels, shared: channels.length > 1 };
  });
  return {
    ...base,
    window: { start: day(start), end: day(end) },
    referrals,
    before: { sessions: Number(b?.s ?? 0), keyEvents: Number(b?.k ?? 0) },
    conversions: referrals.reduce((a, r) => a + r.keyEvents, 0),
  };
}
