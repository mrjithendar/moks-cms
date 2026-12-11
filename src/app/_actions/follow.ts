"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { site } from "@/config/site";
import { clientIp as clientIpFrom } from "@/lib/client-ip";
import { mailchimpConfig, newsletterSettings, webPushSettings } from "@/lib/follow/config";
import { log } from "@/lib/log";
import { hit } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/session";

/**
 * The reader side of the newsletter and browser notifications (D-187). Answers are the same whatever Mailchimp knows
 * about an address, so the form never tells anyone whether an address is subscribed. Addresses and push endpoints are
 * never logged.
 */
export type FollowResult = { ok: true; message: string } | { ok: false; error: string };

const email = z.email().trim().max(200);

async function env() {
  const { effectiveEnv } = await import("@/lib/runtime-settings");
  return effectiveEnv();
}

async function ip() {
  return clientIpFrom(await headers()) ?? "unknown";
}

/** Sign up for the newsletter: Mailchimp emails a confirmation link (double opt-in). */
export async function newsletterSignupAction(address: string, turnstileToken: string | null, website = ""): Promise<FollowResult> {
  const done: FollowResult = { ok: true, message: "Almost there: check your inbox and confirm your subscription." };
  try {
    const e = await env();
    const cfg = mailchimpConfig(e);
    if (!cfg || !newsletterSettings(e, site.name).signup) return { ok: false, error: "The newsletter is not open right now." };
    // A filled hidden field: a bot. It is told it worked and nothing is sent.
    if (website) return done;
    const parsed = email.safeParse(address);
    if (!parsed.success) return { ok: false, error: "Please enter a valid email address." };
    const from = await ip();
    if (!(await hit(`newsletter:${from}`, 5, 3600)) || !(await hit("newsletter:all", 300, 3600))) return { ok: false, error: "Too many signups right now. Please try again later." };
    const { verifyTurnstile } = await import("@/lib/turnstile");
    // The same human check as the contact form; signed-in readers passed one at sign-in.
    if (!(await getSessionUser()) && !(await verifyTurnstile(turnstileToken, from))) return { ok: false, error: "Please complete the human verification again." };
    const { subscribe } = await import("@/lib/follow/mailchimp");
    const outcome = await subscribe(cfg, parsed.data, { tags: ["website"] });
    if (outcome === "invalid") return { ok: false, error: "Mailchimp could not accept this address. Please check it." };
    log.info("newsletter signup", { operation: "newsletter_signup", outcome });
    return done;
  } catch (error) {
    log.warn("newsletter signup failed", { operation: "newsletter_signup", err: error instanceof Error ? error.message : "error" });
    return { ok: false, error: "Signing up did not work just now. Please try again later." };
  }
}

/** Remember this browser's push subscription (PushSubscription.toJSON()). */
export async function pushSubscribeAction(subscription: unknown): Promise<FollowResult> {
  try {
    if (!webPushSettings(await env()).enabled) return { ok: false, error: "Notifications are not available right now." };
    const { parseSubscription, saveSubscription } = await import("@/lib/web-push/service");
    const target = parseSubscription(subscription);
    if (!target) return { ok: false, error: "This browser's notification service is not supported." };
    if (!(await hit(`push:${await ip()}`, 20, 3600))) return { ok: false, error: "Too many requests. Please try again later." };
    await saveSubscription(target);
    return { ok: true, message: "Done: this browser will be notified when a new post goes live." };
  } catch (error) {
    log.warn("push subscribe failed", { operation: "web_push", err: error instanceof Error ? error.message : "error" });
    return { ok: false, error: "Turning on notifications did not work just now. Please try again later." };
  }
}

/** Forget this browser's subscription. Always allowed, even with notifications switched off in the admin. */
export async function pushUnsubscribeAction(endpoint: string): Promise<FollowResult> {
  try {
    if (typeof endpoint !== "string" || endpoint.length > 1000) return { ok: false, error: "Unknown subscription." };
    const { removeSubscription } = await import("@/lib/web-push/service");
    await removeSubscription(endpoint);
    return { ok: true, message: "Notifications are off for this browser." };
  } catch (error) {
    log.warn("push unsubscribe failed", { operation: "web_push", err: error instanceof Error ? error.message : "error" });
    return { ok: false, error: "Turning off notifications did not work just now. Please try again later." };
  }
}
