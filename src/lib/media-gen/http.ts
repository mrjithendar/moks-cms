import { actorOf } from "../admin";
import { reportError, routeFields } from "../http-errors";
import type { Actor } from "../posts";
import { PostError } from "../posts";
import { getSessionUser } from "../session";

/** The /api/admin/media-gen routes: staff only, same-origin for anything that changes something, JSON errors. */
export const mediaJson = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

/** Cookie-authenticated JSON endpoint: refuse cross-site requests (CSRF) by checking Origin. */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function mediaRoute<P extends Record<string, string> = Record<string, never>>(name: string, opts: { mutating?: boolean }, handler: (req: Request, actor: Actor, params: P) => Promise<Response>) {
  return async (req: Request, ctx: { params: Promise<P> }) => {
    if (opts.mutating && !sameOrigin(req)) return mediaJson({ error: "Cross-site request refused." }, 403);
    const user = await getSessionUser();
    if (!user) return mediaJson({ error: "Sign in again." }, 401);
    if (user.role !== "admin" && user.role !== "author") return mediaJson({ error: "Not allowed." }, 403);
    try {
      return await handler(req, actorOf(user), await ctx.params);
    } catch (e) {
      if (e instanceof PostError) return mediaJson({ error: e.message, ...(e.issues?.length ? { issues: e.issues } : {}) }, e.status);
      const ref = reportError(`${name} failed`, e, routeFields(req));
      return mediaJson({ error: "Something went wrong. The error has been logged.", reference: ref.reference }, 500);
    }
  };
}
