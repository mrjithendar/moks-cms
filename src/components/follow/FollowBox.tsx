import { site } from "@/config/site";
import { mailchimpConfig, newsletterSettings, webPushSettings } from "@/lib/follow/config";
import { AskLauncher } from "@/components/ask/AskLauncher";
import { askInlineConfig } from "@/components/ask/AskBlog";
import { FollowForm } from "./FollowForm";

/**
 * Server gate for "Get new posts" at the end of every article and on the homepage (D-187; shown by FollowAndAsk below):
 * the newsletter signup when Admin → Email → Newsletter has the signup box on and Mailchimp is connected (and a human check is available), and the browser notification button
 * when Admin → Email → Browser notifications is on. Nothing is rendered when both are off. A settings read that fails
 * hides the box rather than failing the page. Only the VAPID public key reaches the browser.
 */
async function followState(): Promise<{ siteKey: string | null; pushKey: string | null } | null> {
  try {
    const { effectiveEnv } = await import("@/lib/runtime-settings");
    const env = await effectiveEnv();
    const { turnstileSiteKey } = await import("@/lib/turnstile");
    const siteKey = turnstileSiteKey(env);
    const signup = newsletterSettings(env, site.name).signup && !!mailchimpConfig(env) && !!siteKey;
    const push = webPushSettings(env);
    let pushKey: string | null = null;
    if (push.enabled) {
      const { vapidKeys } = await import("@/lib/web-push/service");
      pushKey = (await vapidKeys(push)).publicKey;
    }
    if (!signup && !pushKey) return null;
    return { siteKey: signup ? siteKey! : null, pushKey };
  } catch {
    return null;
  }
}


/**
 * One "Follow and ask" box (D-333) after an article's sources and previous/next links, and after "Latest writing" on
 * the home page: "Get new posts" and the Ask the Blog card together where both are on. The Ask part is left out where
 * the corner chat already offers it (askInlineConfig), so Ask the Blog shows once per page.
 */
export async function FollowAndAsk({ placement }: { placement: "article" | "home" }) {
  const [state, ask] = await Promise.all([followState(), askInlineConfig(placement === "home" ? "home" : "articles")]);
  if (!state && !ask) return null;
  return (
    <FollowForm
      siteKey={state?.siteKey ?? null}
      pushKey={state?.pushKey ?? null}
      placement={placement}
      ask={ask ? <AskLauncher config={ask} mode="inline" embedded /> : null}
    />
  );
}
