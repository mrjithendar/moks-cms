import { handleWebhookRequest } from "@/lib/alerts/alertmanager";

// Called by Alertmanager (server to server, no cookie); never cached.
export const dynamic = "force-dynamic";

const PLAIN = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };

/**
 * POST /api/alerts/alertmanager: Alertmanager webhook notifications (payload version 4), one email each to the
 * editorial alert recipients (D-374). Off (404) unless ALERTMANAGER_WEBHOOK_TOKEN is set; `Authorization: Bearer
 * <token>` required (401). The handling is lib/alerts/alertmanager.ts handleWebhookRequest, shared with the admin
 * test alert (D-396). See docs/OBSERVABILITY.md, Alerts.
 */
export async function POST(req: Request) {
  const r = await handleWebhookRequest(req);
  return new Response(r.body, { status: r.status, headers: PLAIN });
}
