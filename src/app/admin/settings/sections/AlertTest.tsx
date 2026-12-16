"use client";

import { useActionState } from "react";
import { StatusPill } from "@/components/admin/ui";
import { Alert, Button } from "@/components/ui/form";
import { testAlertAction, type AlertTestState } from "./email-actions";

/**
 * Settings → Email & notifications → Test message: "Send test alert" (D-396). Sends one synthetic Alertmanager
 * notification through the site's alert webhook to the editorial alert recipients. `webhookOn`: the deployment sets
 * ALERTMANAGER_WEBHOOK_TOKEN (the page never sees the token itself).
 */
export function AlertTest({ webhookOn }: { webhookOn: boolean }) {
  const [state, send, sending] = useActionState<AlertTestState, FormData>(testAlertAction, {});
  return (
    <form action={send} className="space-y-4" aria-labelledby="alert-test-title">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="alert-test-title" className="font-semibold text-fg">
          Test alert email
        </h3>
        <StatusPill status={webhookOn ? "configured" : "not configured"} label={webhookOn ? "webhook on" : "webhook off"} />
      </div>
      <p className="text-sm text-fg-muted">
        {webhookOn
          ? "Sends one test alert through the same path as Prometheus alerts from Alertmanager, to the editorial alert recipients. At most 3 every 10 minutes. Nothing is sent until you click."
          : "The Alertmanager webhook is off in this deployment (ALERTMANAGER_WEBHOOK_TOKEN is not set), so Prometheus alerts are not emailed. Sending a test shows what is missing; nothing is emailed."}
      </p>
      <Button type="submit" variant="secondary" loading={sending}>
        {sending ? "Sending…" : "Send test alert"}
      </Button>
      {state.error && <Alert>{state.error}</Alert>}
      {state.ok && <Alert tone="success">{state.ok}</Alert>}
    </form>
  );
}
