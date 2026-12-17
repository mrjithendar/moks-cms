import "server-only";
import { eq } from "drizzle-orm";
import { adsTxt, integrations, READER_REVENUE_PRODUCT, type Integrations } from "@/config/integrations";
import { getDb, schema } from "@/db";
import { audit } from "./audit";
import { broadcastInvalidate, onInvalidate } from "./cache-bus";
import { log } from "./log";
import type { Actor } from "./posts";
import { PostError } from "./posts";
import { seal, unseal, type Sealed } from "./secrets";
import { settingsHref } from "./settings-areas";

/**
 * Runtime settings: options that used to exist only as environment variables. Each group is one section of the
 * Settings area with the same id (lib/settings-areas.ts, e.g. Razorpay under Payments & bookings; rendered by
 * components/admin/RuntimeSettings.tsx). Each field keeps its
 * environment-variable name, and the code reads it through effectiveEnv(): a value saved in the admin wins, an
 * empty field falls back to the deployment's value. Secrets are sealed with SETTINGS_ENCRYPTION_KEY and never
 * sent back to the browser. Changes apply on every replica at once (Redis invalidation; Better Auth is rebuilt).
 *
 * Deliberately NOT here (the admin cannot run, or could lock itself out, without them): DATABASE_URL,
 * REDIS_URL, BETTER_AUTH_SECRET, SETTINGS_ENCRYPTION_KEY, SITE_URL, ADMIN_BOOTSTRAP_TOKEN, APP_ENV, and
 * process-level options read once at start-up (LOG_LEVEL, ACCESS_LOG, OTEL_*, METRICS_PORT, paths).
 */
export type FieldType = "text" | "secret" | "number" | "boolean" | "select" | "textarea";
export type Field = {
  env: string;
  label: string;
  type: FieldType;
  hint?: string;
  placeholder?: string;
  /** Text/secret: allowed pattern. Number: min/max. */
  pattern?: RegExp;
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
  /**
   * Number: shown and entered in a readable unit (MB, seconds, minutes), stored in the variable's own unit, so saved
   * values and the deployment's variables are unchanged. `factor` = stored units per shown unit; min/max stay in
   * stored units.
   */
  scale?: { factor: number; unit: string };
  /**
   * Boolean: the checkbox asks the positive question while the variable stays a "…_DISABLED" switch, so a stored
   * "true" shows unticked ("Use the media library", not "Turn OFF the media library").
   */
  invert?: boolean;
  /**
   * Text: a LiteLLM alias, picked from the aliases LiteLLM lists (owner spec, 15 Dec: pages only pick a named model
   * from the central list; which provider and model answer is set in LiteLLM, D-110). A value saved earlier that
   * LiteLLM no longer lists is kept and marked.
   */
  alias?: boolean;
};

/** Each group is one section of the Settings area with the same id (lib/settings-areas.ts; see settingHref). */
export type Group = { id: string; title: string; description: string; fields: Field[] };

export { toShown, toStored } from "./setting-units";
import { toShown, toStored } from "./setting-units";

/** A switch the admin can force either way; empty ("Deployment default") leaves the deployment's value. */
const ON_OFF = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

const TOKEN_LIST = /^$|^[A-Za-z0-9_-]{10,100}(\s*,\s*[A-Za-z0-9_-]{10,100})*$/;

export const GROUPS: Group[] = [
  {
    id: "verification",
    title: "Search engine verification",
    description: "Proves ownership of jithendar.com in Google Search Console and Bing Webmaster Tools (rendered as <meta> tags). Several tokens: separate with commas.",
    fields: [
      { env: "GOOGLE_SITE_VERIFICATION", label: "Google Search Console token", type: "text", pattern: TOKEN_LIST, placeholder: "content value of google-site-verification" },
      { env: "BING_SITE_VERIFICATION", label: "Bing Webmaster token", type: "text", pattern: TOKEN_LIST, placeholder: "content value of msvalidate.01" },
    ],
  },
  {
    id: "analytics",
    title: "Analytics, ads and consent",
    description: "Google Analytics 4, AdSense and Reader Revenue Manager load only in production and only on public pages; analytics and ads wait for consent where the law requires it.",
    fields: [
      { env: "GA4_MEASUREMENT_ID", label: "GA4 measurement ID", type: "text", pattern: /^$|^G-[A-Z0-9]{4,16}$/, placeholder: "G-XXXXXXXXXX" },
      { env: "ADSENSE_CLIENT_ID", label: "AdSense publisher ID", type: "text", pattern: /^$|^off$|^ca-pub-\d{10,20}$/, placeholder: "ca-pub-2479369059565142", hint: "Empty: ca-pub-2479369059565142 (jithendar.com's account). \"off\" disables ads." },
      { env: "ADSENSE_SLOT_ARTICLE_END", label: "Ad slot: end of article", type: "text", pattern: /^$|^\d{6,20}$/ },
      { env: "ADSENSE_SLOT_LISTING", label: "Ad slot: listings", type: "text", pattern: /^$|^\d{6,20}$/ },
      { env: "ADSENSE_TEST_MODE", label: "Show Google test ads outside production", type: "boolean" },
      {
        env: "CONSENT_DEFAULT",
        label: "Consent default",
        type: "select",
        options: [
          { value: "regional", label: "Regional: ask in EEA, UK and Switzerland; allowed elsewhere" },
          { value: "strict", label: "Strict: ask everyone before analytics or ads" },
        ],
      },
      { env: "ADS_TXT", label: "ads.txt", type: "textarea", hint: "Exactly the line(s) your AdSense account gives you; served at /ads.txt. Empty: /ads.txt returns 404." },
      {
        env: "READER_REVENUE_PRODUCT_ID",
        label: "Reader Revenue Manager product ID",
        type: "text",
        pattern: new RegExp(`^$|^off$|${READER_REVENUE_PRODUCT.source}`),
        placeholder: "ABCDEFGHIJ:openaccess",
        hint: "Google Publisher Center → Reader Revenue Manager → Add code to your site: the isPartOfProductId value. Empty: readerRevenue.productId in site.json (none if unset). \"off\" turns it off.",
      },
    ],
  },
  {
    id: "turnstile",
    title: "Human verification (Cloudflare Turnstile)",
    description: "Protects sign-in, sign-up, comments and the contact form. Cloudflare dashboard → Turnstile → your widget. Wrong keys block sign-in: test in a private window after saving.",
    fields: [
      { env: "TURNSTILE_SITE_KEY", label: "Site key", type: "text", pattern: /^$|^[0-9A-Za-z_-]{10,100}$/ },
      { env: "TURNSTILE_SECRET_KEY", label: "Secret key", type: "secret", pattern: /^$|^[0-9A-Za-z_.-]{10,200}$/ },
    ],
  },
  {
    id: "cloudflare",
    title: "Cloudflare",
    description:
      "Lets the admin bar's Cache menu, Admin → Cache and publishing purge Cloudflare's copies of your pages, when Cloudflare is in front of the site. Cloudflare dashboard → your domain → Overview: Zone ID. My Profile → API Tokens (or Manage account → Account API tokens) → Create Token → Custom token: permission Zone → Cache Purge → Purge, zone resources: this domain only (optional: Zone → Zone → Read, to show the zone and plan in Admin → Cache). Then Test connection. What is purged when content changes is in Settings → System & operations → Cache purging.",
    fields: [
      { env: "CLOUDFLARE_ZONE_ID", label: "Zone ID", type: "text", pattern: /^$|^[a-f0-9]{32}$/, placeholder: "32 hexadecimal characters" },
      { env: "CLOUDFLARE_API_TOKEN", label: "API token", type: "secret", pattern: /^$|^[\x21-\x7e]{20,300}$/, hint: "Only Cache Purge on this zone. Never shown again after saving." },
    ],
  },
  {
    // Split from "cloudflare" (D-154): the policy is System & operations', the zone and token Integrations'. Same env name.
    id: "cloudflare-purge",
    title: "Cache purging",
    description: "What the site asks Cloudflare to forget when content changes. It needs the Cloudflare connection (Settings → Integrations → Cloudflare); without one nothing is purged.",
    fields: [
      {
        env: "CLOUDFLARE_PURGE_ON_PUBLISH",
        label: "Purge Cloudflare when content changes",
        type: "select",
        options: [
          { value: "related", label: "The changed page and the pages that list it (home, listings, feeds, category, tags, author, sitemaps)" },
          { value: "everything", label: "Everything, on every change" },
          { value: "off", label: "Off: Cloudflare refreshes pages on its own schedule" },
        ],
        hint: "Applies when a post, news story, project or page is published, updated, scheduled to go live, unpublished or deleted. Site-wide changes (Appearance, menus, categories) purge everything unless this is Off. Deployment default: the changed page and the pages that list it.",
      },
    ],
  },
  {
    id: "calcom",
    title: "Cal.com bookings",
    description:
      "Bookings, reschedules and cancellations from Cal.com appear in Admin → Bookings. In Cal.com: Settings → Developer → Webhooks → New: subscriber URL https://jithendar.com/api/cal/webhook, events Booking created, rescheduled, cancelled, requested and rejected, and a secret. Paste the same secret here; requests without a valid signature are refused.",
    fields: [{ env: "CAL_WEBHOOK_SECRET", label: "Webhook secret", type: "secret", pattern: /^$|^[\x21-\x7e]{16,200}$/, hint: "At least 16 characters; any printable characters without spaces." }],
  },
  {
    id: "razorpay",
    title: "Razorpay payments (paid calls and invoices)",
    description:
      "Paid calls on /hire-me (Admin → Appearance → Hire me → Paid calls) and the payment links on invoices (Admin → Invoices). Razorpay Dashboard → Account & Settings → API keys: Key ID and Key secret (use rzp_test_ keys first). Then Webhooks → Add: URL https://jithendar.com/api/razorpay/webhook, events payment.captured, payment.failed and order.paid for paid calls and payment_link.paid, payment_link.cancelled and payment_link.expired for invoices, and a secret; paste the same secret here. Payments in a currency other than INR need International payments enabled on the Razorpay account.",
    fields: [
      { env: "RAZORPAY_KEY_ID", label: "Key ID", type: "text", pattern: /^$|^rzp_(test|live)_[A-Za-z0-9]{10,30}$/, placeholder: "rzp_live_…", hint: "Public: sent to the visitor's browser to open Checkout." },
      { env: "RAZORPAY_KEY_SECRET", label: "Key secret", type: "secret", pattern: /^$|^[A-Za-z0-9]{10,100}$/ },
      { env: "RAZORPAY_WEBHOOK_SECRET", label: "Webhook secret", type: "secret", pattern: /^$|^[\x21-\x7e]{12,200}$/, hint: "At least 12 printable characters, no spaces." },
    ],
  },
  {
    // D-187: newsletter signup and new-post campaigns (lib/follow/). Readers' addresses go to Mailchimp only.
    id: "mailchimp",
    title: "Mailchimp",
    description:
      "The newsletter: readers who sign up under an article are added to this Mailchimp audience, and each new post can become a campaign (Email & notifications → Newsletter). Mailchimp → Profile → Extras → API keys → Create a key. Audience → Settings → Audience name and defaults: Audience ID. Mailchimp sends the confirmation email (double opt-in), the unsubscribe link and the campaigns.",
    fields: [
      { env: "MAILCHIMP_API_KEY", label: "API key", type: "secret", pattern: /^$|^[0-9a-f]{32}-us\d{1,3}$/, placeholder: "…-us21", hint: "Ends in your data centre, e.g. -us21. Never shown again after saving." },
      { env: "MAILCHIMP_AUDIENCE_ID", label: "Audience ID", type: "text", pattern: /^$|^[0-9a-z]{6,20}$/, placeholder: "a1b2c3d4e5" },
    ],
  },
  {
    id: "newsletter",
    title: "Newsletter",
    description:
      "A signup box at the end of every article and on the homepage, and what happens in Mailchimp when a post goes live for the first time. A draft campaign is safe: nobody receives it until you press Send in Mailchimp. Needs the Mailchimp connection (Integrations → Mailchimp).",
    fields: [
      { env: "NEWSLETTER_SIGNUP_DISABLED", label: "Show the newsletter signup after articles and on the homepage", type: "boolean", invert: true, hint: "On by default. It appears once Mailchimp is connected (Integrations → Mailchimp)." },
      {
        env: "NEWSLETTER_CAMPAIGNS",
        label: "When a new post goes live",
        type: "select",
        options: [
          { value: "draft", label: "Prepare a draft campaign in Mailchimp (default)" },
          { value: "send", label: "Send the campaign to all subscribers at once" },
          { value: "off", label: "Do nothing in Mailchimp" },
        ],
      },
      { env: "NEWSLETTER_FROM_NAME", label: "From name", type: "text", pattern: /^$|^[^<>\n]{1,100}$/, hint: "Empty: the site's name." },
      { env: "NEWSLETTER_REPLY_TO", label: "Reply-to address", type: "text", pattern: /^$|^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i, placeholder: "newsletter@jithendar.com", hint: "Needed for campaigns. Use an address on a domain you verified in Mailchimp." },
    ],
  },
  {
    id: "web-push",
    title: "Browser notifications",
    description:
      "Readers can ask to be notified in their browser when a new post goes live (a button in the signup box after articles and on the homepage), and turn it off again from the same button. Standard Web Push: no third-party service. The site makes and keeps its own push keys (VAPID); a deployment can set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY instead.",
    fields: [
      { env: "WEB_PUSH_DISABLED", label: "Offer browser notifications and send them for new posts", type: "boolean", invert: true, hint: "On by default." },
      { env: "WEB_PUSH_SUBJECT", label: "Contact for push services", type: "text", pattern: /^$|^(mailto:[^\s@<>]+@[^\s@<>]+|https:\/\/[^\s<>]+)$/, placeholder: "mailto:you@jithendar.com", hint: "Browsers' push services use it if they need to reach you. Empty: mailto: the newsletter reply-to address." },
    ],
  },
  {
    id: "media-limits",
    title: "Image and video generation limits",
    description: "Caps on generation (every image and clip costs money; budgets in money are LiteLLM's). Empty fields keep the default shown.",
    fields: [
      { env: "MEDIA_IMAGE_USER_HOURLY_LIMIT", label: "Images per author per hour", type: "number", min: 0, max: 1000, placeholder: "10" },
      { env: "MEDIA_IMAGE_DAILY_LIMIT", label: "Images per day (whole site)", type: "number", min: 0, max: 10000, placeholder: "50" },
      { env: "MEDIA_VIDEO_USER_HOURLY_LIMIT", label: "Videos per author per hour", type: "number", min: 0, max: 100, placeholder: "3" },
      { env: "MEDIA_VIDEO_DAILY_LIMIT", label: "Videos per day (whole site)", type: "number", min: 0, max: 1000, placeholder: "10" },
      { env: "MEDIA_JOB_USER_CONCURRENCY", label: "Generations at once per author", type: "number", min: 1, max: 10, placeholder: "1" },
      { env: "MEDIA_JOB_SITE_CONCURRENCY", label: "Generations at once (whole site)", type: "number", min: 1, max: 100, placeholder: "no limit" },
      { env: "MEDIA_IMAGE_MAX_ATTEMPTS", label: "Attempts per image job", type: "number", min: 1, max: 5, placeholder: "1", hint: "When the reviewer turns every image down, the crew writes a better prompt and tries again up to this many times." },
      { env: "MEDIA_IMAGE_TIMEOUT_MS", label: "Image request timeout", type: "number", min: 5000, max: 280000, placeholder: "90", scale: { factor: 1000, unit: "seconds" } },
      { env: "MEDIA_VIDEO_TIMEOUT_MS", label: "Give up on a video after", type: "number", min: 60000, max: 1800000, placeholder: "10", scale: { factor: 60000, unit: "minutes" } },
      {
        env: "MEDIA_JOB_STALL_TIMEOUT_MS",
        label: "Fail a stuck image job after",
        type: "number",
        min: 300000,
        max: 86400000,
        placeholder: "off",
        scale: { factor: 60000, unit: "minutes" },
        hint: "D-192. An image or infographic job with no progress for this long is started again once; if it stalls again it fails (error “stalled”), and its draft image and the calendar item follow. 5–1,440 minutes. Empty: off (a runner silent for 10 minutes is restarted up to 3 times, as before). Videos keep their own time limit.",
      },
    ],
  },
  {
    id: "media-ai-label",
    title: "Labels on AI-generated images",
    description:
      "Readers are told when an image was made by an image model (D-143): images kept from Generate, and the news desk's AI covers, carry a small “AI-generated” label on article pages and on listing cards. Infographics and diagrams the site draws from your words are not AI images and are never labelled. Uploaded photos are never labelled.",
    fields: [{ env: "MEDIA_AI_LABEL_OFF", label: "Do not label AI-generated images", type: "boolean", hint: "The label is shown unless this is ticked. It is a reader's cue, not a watermark: the image file is unchanged." }],
  },
  {
    id: "media-alt-text",
    title: "AI alt text",
    description:
      "Media → Attachment details → Suggest alt text, and the library's bulk action for images missing alt text (D-132). A vision model looks at the image and suggests its alt text; nothing is saved until someone accepts it. The model is a LiteLLM alias whose model info says supports_vision; without that, the feature says so and sends nothing. Calls are counted against this site's LiteLLM key and its budget.",
    fields: [
      {
        env: "MEDIA_ALT_TEXT_MODEL",
        label: "Vision model (LiteLLM alias)",
        type: "text",
        alias: true,
        pattern: /^$|^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$/,
        placeholder: "the web app's default alias (LITELLM_MODEL)",
        hint: "One of the aliases LiteLLM lists, for a chat model that reads images (add it in LiteLLM first). Default: LITELLM_MODEL. Used only when LiteLLM's model info for it says supports_vision.",
      },
    ],
  },
  {
    id: "rag-connection",
    title: "MOKS RAG",
    description:
      "The shared Hybrid RAG service (rag-api, Qdrant) that keeps published posts searchable by meaning. Off until a bearer token is set (here or as RAG_BEARER_TOKEN in the deployment). The collection, the index's state and reindexing are in Settings → AI & SEO → Hybrid RAG.",
    fields: [
      { env: "RAG_API_URL", label: "rag-api address", type: "text", pattern: /^$|^https?:\/\/[^\s]{3,300}$/, placeholder: "http://rag-api.rag.svc.cluster.local:8000", hint: "Empty: http://rag-api.rag.svc.cluster.local:8000 (rag-api inside the cluster)." },
      { env: "RAG_BEARER_TOKEN", label: "Bearer token", type: "secret", pattern: /^$|^[\x21-\x7e]{16,300}$/, hint: "rag-api's RAG_BEARER_TOKEN (Secret rag-secrets in namespace rag). Never shown again after saving." },
      { env: "RAG_SERVICE_NAME", label: "Service name (X-Service-Name)", type: "text", pattern: /^$|^[a-z0-9][a-z0-9._-]{0,62}$/, placeholder: "moks-cms", hint: "How rag-api's logs name this site. Empty: moks-cms." },
    ],
  },
  {
    // The connection (address, token, service name) is "rag-connection" in Integrations since D-154. Same env names.
    id: "rag",
    title: "Hybrid RAG",
    description:
      "Publishing or updating a post indexes it in this collection; unpublishing, trashing or deleting it removes it. Sent in the background with retries; saving never waits for it. Needs the MOKS RAG connection (Settings → Integrations → MOKS RAG).",
    fields: [{ env: "RAG_COLLECTION", label: "Collection", type: "text", pattern: /^$|^[a-z0-9_]{1,64}$/, placeholder: "cms_content", hint: "Empty: cms_content." }],
  },
  // KAN-238: the claim verification pilot (lib/editorial/claim-pilot.ts claimPilotEnabled). Default off.
  {
    id: "claim-verification-pilot",
    title: "Claim verification pilot",
    description:
      "A draft-only pilot: an editor opts a Calendar article's draft in from its review page, and the SEO agent's CrewAI verification step checks its claims against the knowledge base through moks-rag's claim verifier. The review page shows each claim's verdict and evidence. Nothing is edited, approved or published by it.",
    fields: [
      { env: "CLAIM_VERIFICATION_PILOT", label: "Claim verification pilot", type: "select", options: ON_OFF, hint: "Editors can opt a draft in from its review page; the CrewAI verification step checks its claims against the knowledge base through moks-rag (KAN-238). Opted-in drafts cannot be published while in the pilot: End pilot on the review page releases a draft, even with this off. Deployment default: off." },
    ],
  },
  {
    id: "x-api",
    title: "X API",
    description:
      "Lets topic discovery and X topic spikes (Editorial → Settings) read X for the publication's topics. console.x.com → your app → Keys and tokens → Bearer Token (app-only; the OAuth 2.0 Client ID and Secret are not used). X bills each request to the developer account's credits; set a spending limit there. Only post counts are read, never post text.",
    fields: [{ env: "X_BEARER_TOKEN", label: "Bearer token", type: "secret", pattern: /^$|^[\x21-\x7e]{30,400}$/, hint: "Never shown again after saving. Regenerating it in the X console makes the saved one stop working." }],
  },
  {
    id: "members",
    title: "Members-only articles",
    description:
      "A post marked “Members only” in the editor shows signed-out readers the first part of the article and a prompt to sign in or create an account. This is how much they see by default; a single post can set its own percentage in the editor.",
    fields: [{ env: "MEMBERS_PREVIEW_PERCENT", label: "Public preview (% of the article)", type: "number", min: 5, max: 95, placeholder: "30", hint: "The cut is made between paragraphs, so the real share is the nearest whole block at or above this." }],
  },
  {
    id: "video-destinations",
    title: "Video destinations",
    description:
      "Where a generated video can go when an author inserts it. The editor offers only destinations that are switched on here and connected in Settings → Integrations. This site's own media library (R2) plays the file directly; Cloudflare Stream, Mux and Bunny Stream encode it for adaptive streaming and the article embeds their player (the video then lives in that service's account, not in Admin → Media).",
    fields: [
      { env: "VIDEO_DEST_R2_DISABLED", label: "Offer this site's own media library (R2) as a destination", type: "boolean", invert: true },
      { env: "CF_STREAM_ENABLED", label: "Cloudflare Stream", type: "boolean", hint: "Its account and token: Settings → Integrations → Cloudflare Stream." },
      { env: "MUX_ENABLED", label: "Mux", type: "boolean", hint: "Its access token: Settings → Integrations → Mux." },
      { env: "BUNNY_STREAM_ENABLED", label: "Bunny Stream", type: "boolean", hint: "Its library and key: Settings → Integrations → Bunny Stream." },
    ],
  },
  {
    // The video services' credentials were in "video-destinations" until D-154. Same env names; the switches stayed there.
    id: "cloudflare-stream",
    title: "Cloudflare Stream",
    description: "Publishes generated videos to Cloudflare Stream for adaptive streaming. Offered in the editor once it is also switched on in Settings → Media & storage → Video destinations.",
    fields: [
      { env: "CF_STREAM_ACCOUNT_ID", label: "Cloudflare account ID", type: "text", pattern: /^$|^[a-f0-9]{32}$/ },
      { env: "CF_STREAM_API_TOKEN", label: "Cloudflare API token", type: "secret", pattern: /^$|^[A-Za-z0-9_\-]{20,200}$/, hint: "A token with the Stream: Edit permission only." },
      { env: "CF_STREAM_CUSTOMER_CODE", label: "Stream customer code", type: "text", pattern: /^$|^[a-z0-9]{6,40}$/, placeholder: "the code in customer-<code>.cloudflarestream.com", hint: "Shown in any Stream embed code in the Cloudflare dashboard." },
    ],
  },
  {
    id: "mux",
    title: "Mux",
    description: "Publishes generated videos to Mux for adaptive streaming. Offered in the editor once it is also switched on in Settings → Media & storage → Video destinations.",
    fields: [
      { env: "MUX_TOKEN_ID", label: "Mux token ID", type: "text", pattern: /^$|^[A-Za-z0-9\-]{10,100}$/ },
      { env: "MUX_TOKEN_SECRET", label: "Mux token secret", type: "secret", pattern: /^$|^[A-Za-z0-9+\/=_\-]{20,200}$/, hint: "An access token with Mux Video read and write." },
    ],
  },
  {
    id: "bunny-stream",
    title: "Bunny Stream",
    description: "Publishes generated videos to a Bunny Stream library for adaptive streaming. Offered in the editor once it is also switched on in Settings → Media & storage → Video destinations.",
    fields: [
      { env: "BUNNY_STREAM_LIBRARY_ID", label: "Bunny video library ID", type: "text", pattern: /^$|^\d{1,10}$/ },
      { env: "BUNNY_STREAM_API_KEY", label: "Bunny library API key", type: "secret", pattern: /^$|^[A-Za-z0-9\-]{20,100}$/, hint: "The Stream library's own key (Stream → library → API), not the account key." },
    ],
  },
  {
    id: "avatars",
    title: "Profile pictures",
    description: "Limits for pictures readers upload on their account page (always re-encoded to 512 px WebP).",
    fields: [
      { env: "AVATAR_MAX_BYTES", label: "Largest upload", type: "number", min: 65536, max: 10485760, placeholder: "2", scale: { factor: 1048576, unit: "MB" } },
      { env: "AVATAR_MAX_DIMENSION", label: "Largest side (px)", type: "number", min: 256, max: 12000, placeholder: "4096" },
      { env: "AVATAR_MIN_DIMENSION", label: "Smallest side (px)", type: "number", min: 16, max: 1024, placeholder: "64" },
    ],
  },
  // KAN-188 (D-435): the Lab, distribution, indexing and tracing settings that were environment-only. The switches are
  // selects (on / off / the deployment's value) so a saved value wins both ways, unlike a checkbox that can only add.
  {
    id: "lab-switches",
    title: "Lab switches",
    description:
      "Which parts of the Lab work. Each one only allows a feature: nothing here creates cloud accounts, starts cloud resources or publishes. Real AWS access and provisioning stay deploy-time switches with the kill switch in Lab (read-only there).",
    fields: [
      { env: "LAB_CLOUD_PLANNING", label: "Cloud experiment planning", type: "select", options: ON_OFF, hint: "Plan, probe, approve and resume Lab experiments. Off: nothing can be approved or resumed. Deployment default: on." },
      { env: "LAB_EVIDENCE_DRAFTS", label: "Draft articles from experiment evidence", type: "select", options: ON_OFF, hint: "A Lab-linked Calendar item is drafted from its experiment's evidence (KAN-217). Such articles still need a person's approval. Deployment default: off." },
      { env: "LAB_MEDIA", label: "Experiment screenshots, recordings and charts", type: "select", options: ON_OFF, hint: "Off refuses every new capture and render. Deployment default: on." },
      { env: "LAB_MEDIA_KINDS", label: "Media kinds allowed", type: "text", pattern: /^$|^[a-z_]{2,30}(\s*,\s*[a-z_]{2,30}){0,19}$/, placeholder: "all kinds", hint: "Comma-separated kinds (for example screenshot, chart). Empty: every kind." },
      { env: "LAB_EVIDENCE_INGEST", label: "Accept signed Lab evidence", type: "select", options: ON_OFF, hint: "Off refuses evidence callbacks from Lab runs. Deployment default: on." },
      { env: "LAB_LEARNING_SUGGESTIONS", label: "Learning suggestions", type: "select", options: ON_OFF, hint: "Draft recipe-change suggestions from repeated failures, for a person to approve. Deployment default: off." },
      { env: "LAB_EVIDENCE_REUSE", label: "Reuse recent evidence", type: "select", options: ON_OFF, hint: "Reuse a matching, still-valid signed result instead of running the same check again. Deployment default: off." },
      { env: "LAB_COST_FORECAST", label: "Cost forecasts", type: "select", options: ON_OFF, hint: "Forecast each experiment's cost from past runs, with an interval. Deployment default: off." },
      { env: "MODEL_OPT_TRIALS", label: "Model and recipe trials", type: "select", options: ON_OFF, hint: "Allow an approved recommendation to be rolled out (a person starts each rollout; Stop restores the pinned setting). Off: the pinned configuration stays in force. Deployment default: off." },
    ],
  },
  {
    id: "lab-limits",
    title: "Lab learning and cost limits",
    description: "How much history the Lab's learning, cost forecasts and model trials need before they act, and how long reused evidence stays valid.",
    fields: [
      { env: "LAB_EVIDENCE_REUSE_MAX_AGE_HOURS", label: "Reused evidence valid for (hours)", type: "number", min: 1, max: 168, placeholder: "24" },
      { env: "LAB_LEARNING_MIN_SAMPLE", label: "Runs before a suggestion", type: "number", min: 3, max: 100, placeholder: "5" },
      { env: "LAB_LEARNING_WINDOW_DAYS", label: "Learning window (days)", type: "number", min: 1, max: 180, placeholder: "30" },
      { env: "LAB_COST_MIN_HISTORY", label: "Past runs before a forecast", type: "number", min: 3, max: 100, placeholder: "5" },
      { env: "LAB_COST_WINDOW_DAYS", label: "Cost history window (days)", type: "number", min: 7, max: 730, placeholder: "180" },
      { env: "MODEL_OPT_MIN_PAIRS", label: "Paired runs before a recommendation", type: "number", min: 10, max: 1000, placeholder: "30" },
      { env: "MODEL_OPT_MIN_HELD_OUT", label: "Held-out runs before a recommendation", type: "number", min: 5, max: 500, placeholder: "10" },
    ],
  },
  {
    id: "lab-publishing",
    title: "Experiment code publishing",
    description:
      "Where approved experiment code is published (a pull request to the Lab's GitHub repository). Nothing is published without a person's approval of each bundle, and nothing at all without the token in Settings → Integrations → GitHub (Lab experiment code).",
    fields: [
      { env: "LAB_PUBLISH", label: "Publishing", type: "select", options: [{ value: "on", label: "On" }, { value: "off", label: "Paused: prepared bundles are kept" }], hint: "Deployment default: on (it still needs the token and each bundle's approval)." },
      { env: "LAB_PUBLISH_REPO", label: "Repository (owner/name)", type: "text", pattern: /^$|^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/, placeholder: "moks-tech/moks-lab" },
    ],
  },
  {
    id: "distribution-settings",
    title: "Distribution",
    description:
      "Sending published articles to LinkedIn, X, the newsletter, GitHub and the RSS feed. Each delivery still needs a person's approval; the channels' accounts are in Settings → Integrations → Distribution channels.",
    fields: [
      { env: "DISTRIBUTION_LIVE_ADAPTERS", label: "Deliver to outside channels", type: "select", options: ON_OFF, hint: "Off: only the RSS feed is available; LinkedIn, X, newsletter and GitHub deliveries cannot be approved. Deployment default: off." },
      { env: "DISTRIBUTION_PAUSED", label: "Emergency pause", type: "select", options: [{ value: "on", label: "Paused: nothing is sent" }, { value: "off", label: "Not paused" }], hint: "Deployment default: not paused." },
      { env: "DISTRIBUTION_MAX_ATTEMPTS", label: "Attempts per delivery", type: "number", min: 1, max: 20, placeholder: "5" },
      { env: "DISTRIBUTION_TIMEOUT_MS", label: "Send timeout", type: "number", min: 1000, max: 120000, placeholder: "20", scale: { factor: 1000, unit: "seconds" } },
      { env: "DISTRIBUTION_RATE_LINKEDIN", label: "LinkedIn posts per day", type: "number", min: 0, max: 1000, placeholder: "5" },
      { env: "DISTRIBUTION_RATE_X", label: "X posts per day", type: "number", min: 0, max: 1000, placeholder: "10" },
      { env: "DISTRIBUTION_RATE_NEWSLETTER", label: "Newsletter campaigns per day", type: "number", min: 0, max: 1000, placeholder: "1" },
      { env: "DISTRIBUTION_RATE_RSS", label: "RSS items per day", type: "number", min: 0, max: 1000, placeholder: "60" },
      { env: "DISTRIBUTION_RATE_GITHUB", label: "GitHub cross-links per day", type: "number", min: 0, max: 1000, placeholder: "10" },
    ],
  },
  {
    id: "distribution-channels",
    title: "Distribution channels",
    description: "The accounts distribution posts as. Delivery also needs Deliver to outside channels on (Settings → Integrations → LinkedIn → Distribution delivery) and a person's approval of each delivery.",
    fields: [
      { env: "LINKEDIN_ACCESS_TOKEN", label: "LinkedIn access token", type: "secret", pattern: /^$|^[\x21-\x7e]{20,2000}$/, hint: "w_member_social (or w_organization_social). Never shown again after saving." },
      { env: "LINKEDIN_AUTHOR_URN", label: "LinkedIn author", type: "text", pattern: /^$|^urn:li:(person|organization):[A-Za-z0-9_-]+$/, placeholder: "urn:li:person:…" },
      { env: "LINKEDIN_API_VERSION", label: "LinkedIn API version", type: "text", pattern: /^$|^\d{6}(\.\d{2})?$/, placeholder: "202412" },
      { env: "X_USER_ACCESS_TOKEN", label: "X user access token", type: "secret", pattern: /^$|^[\x21-\x7e]{20,2000}$/, hint: "A user-context token with tweet.write. The X API bearer token (topic discovery) cannot post. Never shown again after saving." },
      { env: "X_ACCOUNT_HANDLE", label: "X account", type: "text", pattern: /^$|^@?[A-Za-z0-9_]{1,15}$/, placeholder: "@handle" },
      { env: "GITHUB_CROSSLINK_TOKEN", label: "GitHub token", type: "secret", pattern: /^$|^[\x21-\x7e]{20,300}$/, hint: "Discussions or issues on the repository below only. Never shown again after saving." },
      { env: "GITHUB_CROSSLINK_REPO", label: "GitHub repository (owner/name)", type: "text", pattern: /^$|^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/ },
    ],
  },
  {
    id: "indexing-settings",
    title: "Indexing submissions",
    description: "How approved URLs are sent to IndexNow and Bing: the emergency pause, attempts and daily quotas. The Bing key is in Settings → Integrations → Bing Webmaster.",
    fields: [
      { env: "INDEXING_SUBMISSIONS_PAUSED", label: "Emergency pause", type: "select", options: [{ value: "on", label: "Paused: approved URLs wait" }, { value: "off", label: "Not paused" }], hint: "Deployment default: not paused." },
      { env: "INDEXING_MAX_ATTEMPTS", label: "Attempts per URL", type: "number", min: 1, max: 20, placeholder: "6" },
      { env: "INDEXNOW_DAILY_QUOTA", label: "IndexNow URLs per day", type: "number", min: 0, max: 10000, placeholder: "1000" },
      { env: "BING_WEBMASTER_DAILY_QUOTA", label: "Bing URLs per day", type: "number", min: 0, max: 10000, placeholder: "10" },
    ],
  },
  {
    id: "bing-webmaster",
    title: "Bing Webmaster",
    description: "The Bing Webmaster API key used to submit approved URLs to Bing (Settings → AI & SEO → Indexing submissions).",
    fields: [{ env: "BING_WEBMASTER_API_KEY", label: "API key", type: "secret", pattern: /^$|^[A-Za-z0-9]{16,100}$/, hint: "Bing Webmaster Tools → Settings → API access. Never shown again after saving." }],
  },
  {
    id: "lab-github",
    title: "GitHub (Lab experiment code)",
    description: "The token approved experiment code is published with (Settings → AI & SEO → Experiment code publishing names the repository and can pause it).",
    fields: [{ env: "LAB_PUBLISH_GITHUB_TOKEN", label: "GitHub token", type: "secret", pattern: /^$|^[\x21-\x7e]{20,300}$/, hint: "Contents and pull requests on that repository only. Never shown again after saving." }, ],
  },
  {
    id: "alertmanager",
    title: "Alertmanager",
    description: "The token the cluster's Alertmanager sends alerts to this site with. Which alerts exist is set in Git (the SLO rules), not here.",
    fields: [{ env: "ALERTMANAGER_WEBHOOK_TOKEN", label: "Alertmanager webhook token", type: "secret", pattern: /^$|^[\x21-\x7e]{20,300}$/, hint: "The bearer token Alertmanager sends to /api/alerts/alertmanager. Never shown again after saving." }, ],
  },
  {
    id: "seo-intel-pauses",
    title: "SEO intelligence pauses",
    description: "Emergency pauses that override the switches on the SEO pages: the attention list, AI answer-engine recommendations, and which AI assistants are asked.",
    fields: [
      { env: "SEO_ATTENTION_PAUSED", label: "Pause the attention list", type: "select", options: [{ value: "on", label: "Paused" }, { value: "off", label: "Not paused" }] },
      { env: "SEO_AI_GEO_RECOMMENDATIONS_PAUSED", label: "Pause AI answer-engine recommendations", type: "select", options: [{ value: "on", label: "Paused" }, { value: "off", label: "Not paused" }] },
      { env: "SEO_AI_VISIBILITY_DISABLED_PROVIDERS", label: "AI assistants not asked", type: "text", pattern: /^$|^[a-z0-9_-]{2,30}(\s*,\s*[a-z0-9_-]{2,30}){0,19}$/, placeholder: "none", hint: "Comma-separated (for example chatgpt, gemini), or all." },
    ],
  },
  {
    id: "editorial-timeline",
    title: "Editorial timeline",
    description: "Stage details on the Calendar timeline. Article lineage in traces (LINEAGE_EXPORT_ENABLED) stays in the deployment: it is read when a pod starts, together with the span filter that strips prompts and secrets.",
    fields: [
      { env: "EDITORIAL_TIMELINE_STAGE_DETAILS", label: "Stage details on the Calendar timeline", type: "select", options: ON_OFF, hint: "Deployment default: on." },
    ],
  },
];

/** Where a group's form is: its section of the Settings area (`/admin/settings/<category>?section=<id>`). */
export function settingHref(groupId: string): string {
  const g = GROUPS.find((x) => x.id === groupId);
  if (!g) throw new Error(`Unknown settings group ${groupId}`);
  return settingsHref(g.id);
}

const FIELDS = new Map(GROUPS.flatMap((g) => g.fields.map((f) => [f.env, f] as const)));
const KEY = "runtime";

type Stored = { values: Record<string, string>; secrets: Record<string, Sealed> };
type CacheState = { promise: Promise<Stored> | null; expiresAt: number };
/** Bounded per-process TTL so worker pods still see newly saved secrets even if a pub/sub invalidation was missed. */
const CACHE_TTL_MS = 30_000;
const g = globalThis as unknown as { __runtimeSettingsCache?: CacheState };
const cacheState: CacheState = (g.__runtimeSettingsCache ??= { promise: null, expiresAt: 0 });
onInvalidate("integrations", () => {
  cacheState.promise = null;
  cacheState.expiresAt = 0;
});

async function readStored(fresh = false): Promise<Stored> {
  const now = Date.now();
  if (fresh || !cacheState.promise || now >= cacheState.expiresAt) {
    cacheState.expiresAt = now + CACHE_TTL_MS;
    cacheState.promise = (async () => {
      const db = await getDb();
      const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, KEY));
      const v = (row?.value as Partial<Stored> | undefined) ?? {};
      return { values: v.values ?? {}, secrets: v.secrets ?? {} };
    })().catch((err) => {
      cacheState.promise = null;
      cacheState.expiresAt = 0;
      throw err;
    });
  }
  return cacheState.promise;
}

/**
 * process.env with every runtime setting saved in the admin laid over it. Pass it to the existing env-reading
 * helpers (integrations(), adsTxt(), avatarLimits(), generationLimits()…). Pass `{ fresh: true }` in background jobs
 * and CrewAI callbacks to bypass the short in-process cache. Never throws: with the database unavailable it is just
 * process.env.
 */
export async function effectiveEnv(opts: { fresh?: boolean } = {}): Promise<Record<string, string | undefined>> {
  const stored = await readStored(opts.fresh).catch((err) => {
    log.warn("runtime settings read failed; falling back to process.env", { event: "runtime_settings_read_failed", err });
    return { values: {}, secrets: {} } as Stored;
  });
  const env: Record<string, string | undefined> = { ...process.env };
  for (const [k, v] of Object.entries(stored.values)) if (FIELDS.has(k) && v !== "") env[k] = v;
  for (const [k, v] of Object.entries(stored.secrets)) {
    if (!FIELDS.has(k)) continue;
    try {
      env[k] = unseal(v);
    } catch (err) {
      /* sealed with another SETTINGS_ENCRYPTION_KEY: ignore, the deployment value applies */
      log.warn("runtime setting secret could not be unsealed; falling back to process.env", { event: "runtime_secret_unseal_failed", envKey: k, err });
    }
  }
  return env;
}

/** Whether a secret env key is currently supplied by the admin database, the deployment env, or neither. */
export async function secretSource(envKey: string, opts: { fresh?: boolean } = {}): Promise<"admin" | "env" | null> {
  const stored = await readStored(opts.fresh).catch(() => ({ values: {}, secrets: {} }) as Stored);
  const sealed = stored.secrets[envKey];
  if (sealed) {
    try {
      if (unseal(sealed).trim()) return "admin";
    } catch {
      /* fall through to env */
    }
  }
  return process.env[envKey]?.trim() ? "env" : null;
}

export type FieldState = { env: string; value: string; hasSecret: boolean; fromDeployment: string | null; secretInDeployment: boolean };

/** What the admin form may show: saved values, whether a secret is stored, and the deployment fallback (never secrets). */
export async function runtimeSummary(): Promise<Record<string, FieldState>> {
  const stored = await readStored(true);
  const out: Record<string, FieldState> = {};
  for (const f of FIELDS.values()) {
    const env = process.env[f.env]?.trim() || null;
    out[f.env] = {
      env: f.env,
      value: f.type === "secret" ? "" : (stored.values[f.env] ?? ""),
      hasSecret: Boolean(stored.secrets[f.env]),
      fromDeployment: f.type === "secret" ? null : env,
      secretInDeployment: f.type === "secret" && Boolean(env),
    };
  }
  return out;
}

/**
 * Save one group. Empty text/number fields clear the admin value (deployment value applies again); an empty
 * secret field keeps the stored secret unless "clear" is ticked.
 */
export async function saveRuntimeGroup(actor: Actor, groupId: string, input: Record<string, string>, clearSecrets: string[] = []) {
  if (actor.role !== "admin") throw new PostError("Only admins can change these settings.", 403);
  const group = GROUPS.find((g) => g.id === groupId);
  if (!group) throw new PostError("Unknown settings group.", 404);
  const stored = await readStored(true);
  const values = { ...stored.values };
  const secrets = { ...stored.secrets };
  const issues: string[] = [];
  const changed: string[] = [];
  for (const f of group.fields) {
    const raw = (input[f.env] ?? "").replace(/\r\n?/g, "\n");
    const v = f.env === "X_BEARER_TOKEN" ? raw.trim().replace(/^Bearer\s+/i, "").trim() : raw.trim();
    if (f.type === "secret") {
      if (clearSecrets.includes(f.env)) {
        if (secrets[f.env]) changed.push(f.env);
        delete secrets[f.env];
      } else if (v) {
        if (f.pattern && !f.pattern.test(v)) issues.push(`${f.label}: not a valid value.`);
        else {
          secrets[f.env] = seal(v);
          changed.push(f.env);
        }
      }
      continue;
    }
    if (f.type === "boolean") {
      // An inverted field's checkbox says "use it": ticked stores nothing (the default, on), unticked stores "true".
      const next = (v === "true") !== Boolean(f.invert) ? "true" : "";
      if ((values[f.env] ?? "") !== next) changed.push(f.env);
      if (next) values[f.env] = next;
      else delete values[f.env];
      continue;
    }
    if (f.type === "number" && v !== "") {
      // A scaled field is entered in its shown unit (MB, seconds) and checked and stored in the variable's own unit.
      const n = Number(toStored(f, v));
      if (!Number.isInteger(n) || (f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) {
        issues.push(
          f.scale
            ? `${f.label}: a number from ${toShown(f, String(f.min))} to ${toShown(f, String(f.max))} ${f.scale.unit}.`
            : `${f.label}: a whole number from ${f.min} to ${f.max}.`,
        );
        continue;
      }
      if (f.scale) {
        const next = String(n);
        if ((values[f.env] ?? "") !== next) changed.push(f.env);
        values[f.env] = next;
        continue;
      }
    }
    if (f.type === "select" && v !== "" && !f.options?.some((o) => o.value === v)) {
      issues.push(`${f.label}: choose one of the options.`);
      continue;
    }
    if (f.type === "textarea" && v.length > 10_000) {
      issues.push(`${f.label}: at most 10,000 characters.`);
      continue;
    }
    if (f.pattern && !f.pattern.test(v)) {
      issues.push(`${f.label}: not a valid value.`);
      continue;
    }
    if ((values[f.env] ?? "") !== v) changed.push(f.env);
    if (v) values[f.env] = v;
    else delete values[f.env];
  }
  if (issues.length) throw new PostError("Some values are not valid.", 400, issues);
  const db = await getDb();
  const value = { values, secrets };
  await db
    .insert(schema.setting)
    .values({ key: KEY, value, updatedBy: actor.id })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value, updatedBy: actor.id, updatedAt: new Date() } });
  broadcastInvalidate("integrations");
  // Names only: values (and certainly secrets) stay out of the audit log.
  await audit(actor, "integrations.runtime", groupId, { changed });
}

/**
 * Set or clear one text runtime setting, leaving every other saved value as it is (KAN-220, D-425: an approved model
 * recommendation is applied, and reversed, through this owner by an admin action; nothing calls it on its own).
 * Checked like the group form; an empty value clears the admin value so the deployment's applies again. Returns the
 * value saved before ("" when there was none), which the caller keeps to restore it. Admins only; audit-logged like a
 * form save, names only.
 */
export async function setRuntimeValue(actor: Actor, envKey: string, value: string, opts: { via?: string } = {}): Promise<{ previous: string }> {
  if (actor.role !== "admin") throw new PostError("Only admins can change these settings.", 403);
  const field = FIELDS.get(envKey);
  if (!field || field.type !== "text") throw new PostError("Not a text runtime setting.", 400);
  const group = GROUPS.find((g) => g.fields.includes(field))!;
  const v = value.trim();
  if (field.pattern && !field.pattern.test(v)) throw new PostError(`${field.label}: not a valid value.`, 400);
  const stored = await readStored(true);
  const previous = stored.values[envKey] ?? "";
  const values = { ...stored.values };
  if (v) values[envKey] = v;
  else delete values[envKey];
  const db = await getDb();
  const next = { values, secrets: stored.secrets };
  await db
    .insert(schema.setting)
    .values({ key: KEY, value: next, updatedBy: actor.id })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: next, updatedBy: actor.id, updatedAt: new Date() } });
  broadcastInvalidate("integrations");
  await audit(actor, "integrations.runtime", group.id, { changed: previous === v ? [] : [envKey], ...(opts.via ? { via: opts.via } : {}) });
  return { previous };
}

/** Analytics, ads, verification and consent with the admin's runtime settings applied (see config/integrations.ts). */
export async function runtimeIntegrations(): Promise<Integrations> {
  return integrations(await effectiveEnv());
}

/** /ads.txt body with the admin's runtime settings applied. */
export async function runtimeAdsTxt(): Promise<string | null> {
  return adsTxt(await effectiveEnv());
}
