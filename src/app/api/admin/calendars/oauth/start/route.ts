import { authorizeUrl, createState, oauthClient, type OAuthProvider } from "@/lib/calendars/oauth";
import { SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/calendars/oauth/start?provider=google|microsoft — send the admin to Google or Microsoft to allow
 * calendar access. The state is signed and bound to this admin, so the callback only accepts their own sign-in.
 */
export const GET = seoRoute("calendars-oauth-start", { rate: { max: 10, windowSeconds: 60 } }, async (_req, ctx) => {
  const provider = ctx.query.get("provider");
  if (provider !== "google" && provider !== "microsoft") throw new SeoApiError("Pick Google or Microsoft 365.", 400, "invalid");
  if (!oauthClient(provider as OAuthProvider)) throw new SeoApiError(`${provider === "google" ? "Google" : "Microsoft 365"} sign-in is not set up on this server yet (docs/CALENDARS.md).`, 409, "not_configured");
  return new Response(null, { status: 302, headers: { Location: authorizeUrl(provider, createState(provider, ctx.user.id)), "Cache-Control": "no-store" } });
});
