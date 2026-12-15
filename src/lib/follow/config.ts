/**
 * Newsletter (Mailchimp) and browser notification settings (D-187), read from the runtime settings
 * (lib/runtime-settings.ts groups "mailchimp", "newsletter" and "web-push"): a value saved in the admin wins, an empty
 * field falls back to the deployment's environment (Secret jithendar-com-env). Pure: pass `effectiveEnv()`.
 */
type Env = Record<string, string | undefined>;

const on = (v: string | undefined) => v === "true" || v === "1";
const trimmed = (v: string | undefined) => (v ?? "").trim();

/** Mailchimp API keys end in the data centre, e.g. `…-us21`; the API host is `us21.api.mailchimp.com`. */
export const MAILCHIMP_KEY = /^[0-9a-f]{32}-(us\d{1,3})$/;
export const MAILCHIMP_AUDIENCE = /^[0-9a-z]{6,20}$/;

export type MailchimpConfig = { apiKey: string; dataCenter: string; audienceId: string };

/** The Mailchimp connection, or null while the key or audience is missing or malformed. */
export function mailchimpConfig(env: Env): MailchimpConfig | null {
  const apiKey = trimmed(env.MAILCHIMP_API_KEY);
  const audienceId = trimmed(env.MAILCHIMP_AUDIENCE_ID);
  const m = MAILCHIMP_KEY.exec(apiKey);
  if (!m || !MAILCHIMP_AUDIENCE.test(audienceId)) return null;
  return { apiKey, dataCenter: m[1]!, audienceId };
}

/** What a newly live post does in Mailchimp: nothing, a draft campaign an admin sends, or a campaign sent at once. */
export type CampaignMode = "off" | "draft" | "send";

export type NewsletterSettings = {
  /** The signup box after articles and on the homepage, and the signup action itself. */
  signup: boolean;
  campaigns: CampaignMode;
  fromName: string;
  replyTo: string;
};

export function newsletterSettings(env: Env, siteName: string): NewsletterSettings {
  const mode = trimmed(env.NEWSLETTER_CAMPAIGNS);
  return {
    // On unless switched off (an inverted admin checkbox stores NEWSLETTER_SIGNUP_DISABLED). The box still waits for Mailchimp.
    signup: !on(env.NEWSLETTER_SIGNUP_DISABLED),
    // Default: a draft. A draft reaches nobody; sending to every subscriber is an explicit choice.
    campaigns: mode === "off" || mode === "send" ? mode : "draft",
    fromName: trimmed(env.NEWSLETTER_FROM_NAME) || siteName,
    replyTo: trimmed(env.NEWSLETTER_REPLY_TO),
  };
}

export type WebPushSettings = { enabled: boolean; subject: string; publicKey: string; privateKey: string };

export function webPushSettings(env: Env): WebPushSettings {
  return {
    // On unless switched off (WEB_PUSH_DISABLED). Needs no keys: the site makes its own VAPID pair.
    enabled: !on(env.WEB_PUSH_DISABLED),
    subject: trimmed(env.WEB_PUSH_SUBJECT),
    publicKey: trimmed(env.VAPID_PUBLIC_KEY),
    privateKey: trimmed(env.VAPID_PRIVATE_KEY),
  };
}

/** A post is announced only if it went live recently: a restored, re-dated or imported old post is never announced. */
export const ANNOUNCE_MAX_AGE_MS = 48 * 3600_000;
