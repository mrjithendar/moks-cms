import { authorized, deliverNotification, finish, MAX_BODY_CHARS, webhookToken } from "@/lib/alerts/alertmanager";
import { readBodyTextOrNull } from "@/lib/read-body";

// Called by Alertmanager (server to server, no cookie); never cached.
export const dynamic = "force-dynamic";

const PLAIN = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };
const answer = (r: { status: number; body: string }) => new Response(r.body, { status: r.status, headers: PLAIN });

/**
 * POST /api/alerts/alertmanager: Alertmanager webhook notifications (payload version 4), one email each to the
 * editorial alert recipients (D-373). Off (404) unless ALERTMANAGER_WEBHOOK_TOKEN is set; `Authorization: Bearer
 * <token>` required (401). See lib/alerts/alertmanager.ts and docs/OBSERVABILITY.md, Alerts.
 */
export async function POST(req: Request) {
  const token = webhookToken();
  if (!token) return answer({ status: 404, body: "Not found." });
  if (!authorized(req.headers.get("authorization"), token)) return answer(finish({ status: 401, body: "Unauthorized.", outcome: "unauthorized" }));
  // Authorised, but still stop reading at the limit, with or without a Content-Length.
  const raw = await readBodyTextOrNull(req, MAX_BODY_CHARS);
  if (raw === null) return answer(finish({ status: 413, body: "Too large.", outcome: "invalid" }));
  return answer(await deliverNotification(raw));
}
