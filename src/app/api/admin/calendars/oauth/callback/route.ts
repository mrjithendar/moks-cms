import { absoluteUrl } from "@/config/site";
import { exchangeCode, readState } from "@/lib/calendars/oauth";
import { accountOf, saveOAuthConnection } from "@/lib/calendars/store";
import { seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const back = (q: Record<string, string>) => new Response(null, { status: 302, headers: { Location: absoluteUrl(`/admin/calendar/settings?${new URLSearchParams({ group: "calendar", ...q }).toString()}`), "Cache-Control": "no-store" } });

/**
 * GET /api/admin/calendars/oauth/callback — Google or Microsoft sends the admin back here. The code is exchanged for
 * tokens on the server; the refresh token is sealed and saved; the admin lands on Connected calendar to pick a calendar.
 */
export const GET = seoRoute("calendars-oauth-callback", { rate: { max: 10, windowSeconds: 60 } }, async (_req, ctx) => {
  const state = readState(ctx.query.get("state"), ctx.user.id);
  if (!state) return back({ error: "The sign-in expired or was started by someone else. Press Connect again." });
  const denied = ctx.query.get("error");
  if (denied) return back({ error: denied === "access_denied" ? "Calendar access was not allowed." : "The sign-in did not finish. Press Connect again." });
  const code = ctx.query.get("code");
  if (!code) return back({ error: "The sign-in did not finish. Press Connect again." });
  try {
    const tokens = await exchangeCode(state.provider, code);
    const account = await accountOf(state.provider, tokens.accessToken);
    const id = await saveOAuthConnection(state.provider, tokens, account, ctx.user.id);
    await ctx.audit("calendars.connect", id, { provider: state.provider, account });
    return back({ connected: id });
  } catch (e) {
    return back({ error: `The calendar could not be connected: ${(e as Error).message}`.slice(0, 200) });
  }
});
