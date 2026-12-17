import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { ATTRIBUTION_LIMITS } from "@/lib/distribution/attribution";
import { CHANNEL_SPECS } from "@/lib/distribution/channels";
import type { DistributionData } from "@/lib/distribution/view";
import { DistributionDeliveryActions, DistributionFollowUp, DistributionPreviewForm, DistributionResume, DistributionSuppressForm, DistributionSwitches } from "./DistributionActions";

/**
 * Editorial settings → Publishing → Promotion → Distribution (KAN-224, D-429): expandable sections under the
 * promotion settings (no new page), admins only (the settings page is). Channels and why a channel is disabled
 * (setting names only), previews with their checks, the per-channel approval of the exact post, dispatch state,
 * reconciliation of unknown outcomes, receipts and the attribution limits. No credential or address is shown.
 */
function Section({ id, title, aside, open, children }: { id: string; title: string; aside?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <Card>
      <details className="group" open={open}>
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
          <h4 id={id} className="font-semibold text-fg">{title}</h4>
          {aside}
        </summary>
        <div className="mt-3 space-y-3">{children}</div>
      </details>
    </Card>
  );
}

const when = (iso: string | null) => (iso ? `${iso.replace("T", " ").slice(0, 16)} UTC` : "—");
const PILL: Record<string, string> = { draft: "pending", approved: "ok", sending: "pending", retry: "pending", ambiguous: "down", parked: "off", sent: "ok", stale: "off", failed: "down", cancelled: "off" };
const LABEL: Record<string, string> = {
  draft: "waiting for approval",
  approved: "approved",
  sending: "sending",
  retry: "retrying",
  ambiguous: "outcome unknown: reconcile",
  parked: "parked (channel)",
  sent: "sent",
  stale: "stale (article changed)",
  failed: "failed",
  cancelled: "cancelled",
};
const RECONCILABLE = new Set(["github", "newsletter"]);

export function DistributionView({ data }: { data: DistributionData }) {
  const paused = data.settings.paused || data.pausedByEnv;
  const open = data.deliveries.filter((d) => !["sent", "cancelled", "stale", "failed"].includes(d.status));
  const parkedChannels = [...new Set(data.deliveries.filter((d) => d.status === "parked").map((d) => d.channel))];
  const ambiguous = data.deliveries.filter((d) => d.status === "ambiguous").length;
  return (
    <div className="space-y-4" data-testid="distribution">
      <Section
        id="distribution-channels"
        title={`Distribution: channels and approvals (${open.length} open)`}
        aside={<StatusPill status={paused ? "off" : ambiguous ? "down" : "ok"} label={paused ? "paused" : ambiguous ? `${ambiguous} to reconcile` : "approval required"} />}
      >
        <p className="text-sm text-fg-muted">
          Prepare a post of a published article for LinkedIn, X, the newsletter, the RSS feed or a GitHub cross-link. Each preview is built from the article as it was approved and published, with its canonical link, campaign parameters, an image the channel takes and the image&apos;s alternative text. Nothing goes out until an admin approves that exact post, for that audience, account and time; editing the post or the article afterwards withdraws the approval. Each channel is sent and recovers on its own.
        </p>
        <Table head={<tr><th className={th}>Channel</th><th className={th}>State</th><th className={th}>Account</th><th className={th}>Limit an hour</th></tr>}>
          {data.channels.map((c) => (
            <tr key={c.channel}>
              <td className={td}>{CHANNEL_SPECS[c.channel].label}</td>
              <td className={td}>
                <StatusPill status={c.available ? "ok" : "off"} label={c.available ? "available" : "disabled"} />
                {c.why && <p className="mt-1 text-xs text-fg-subtle">{c.why}</p>}
              </td>
              <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{c.account ?? "—"}</td>
              <td className={td}>{data.rates[c.channel]}</td>
            </tr>
          ))}
        </Table>
        <p className="text-xs text-fg-subtle">
          {data.liveAdapters ? "Live adapters are allowed in this deployment." : "Live adapters are off in this deployment (DISTRIBUTION_LIVE_ADAPTERS): only RSS can be recorded."}
          {data.pausedByEnv && " Paused by DISTRIBUTION_PAUSED in the deployment."}
        </p>
        <DistributionSwitches paused={data.settings.paused} />
        {parkedChannels.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {parkedChannels.map((c) => (
              <DistributionResume key={c} channel={c} label={CHANNEL_SPECS[c].label} />
            ))}
          </div>
        )}
        {data.error && <p className="text-sm text-fg-muted">{data.error}</p>}
        {data.articles.length > 0 ? (
          <DistributionPreviewForm
            articles={data.articles}
            channels={data.channels.map((c) => ({ id: c.channel, label: CHANNEL_SPECS[c.channel].label, audiences: [...CHANNEL_SPECS[c.channel].audiences] }))}
          />
        ) : (
          <p className="text-sm text-fg-muted">No published article yet.</p>
        )}
      </Section>
      <Section id="distribution-deliveries" title={`Distribution: previews and deliveries (${data.deliveries.length})`} open={open.length > 0}>
        {data.deliveries.length === 0 ? (
          <p className="text-sm text-fg-muted">No delivery yet.</p>
        ) : (
          <ul className="space-y-3">
            {data.deliveries.map((d) => (
              <li key={d.id} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-fg">
                    {CHANNEL_SPECS[d.channel].label} · {d.audience} · {d.account}
                  </p>
                  <StatusPill status={PILL[d.status] ?? "unknown"} label={LABEL[d.status] ?? d.status} />
                </div>
                <p className="text-xs text-fg-subtle">
                  Send at {when(d.scheduleAt)}
                  {d.approvedBy ? ` · approved by ${d.approvedBy} ${when(d.approvedAt)}` : ""}
                  {d.sentAt ? ` · sent ${when(d.sentAt)}` : ""}
                  {d.attempts ? ` · ${d.attempts} attempt${d.attempts === 1 ? "" : "s"}` : ""}
                </p>
                {d.title && <p className="mt-2 text-sm font-medium text-fg">{d.title}</p>}
                <pre className="mt-1 whitespace-pre-wrap text-sm text-fg">{d.body}</pre>
                <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">Link: {d.link}</p>
                {d.media && <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">Image: {d.media.url} · alt: {d.media.alt || "missing"}</p>}
                {d.checks.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-xs text-fg-muted">
                    {d.checks.map((c) => (
                      <li key={c.text}>{c.blocking ? `Must fix: ${c.text}` : c.text}</li>
                    ))}
                  </ul>
                )}
                {(d.statusReason || d.lastError) && <p className="mt-1 text-xs text-fg-muted">{d.statusReason ?? d.lastError}</p>}
                {d.providerUrl && <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">Posted at: {d.providerUrl}</p>}
                {d.followUpRequired && (
                  <div className="mt-2 space-y-1">
                    <p className="text-xs text-fg-muted">Needs a person&apos;s follow-up: {d.followUpNote}. Nothing is deleted or reposted automatically.</p>
                    <DistributionFollowUp id={d.id} />
                  </div>
                )}
                <div className="mt-2">
                  <DistributionDeliveryActions id={d.id} status={d.status} digest={d.digest} title={d.title} body={d.body} alt={d.media ? d.media.alt : null} reconcilable={RECONCILABLE.has(d.channel)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section id="distribution-receipts" title="Distribution: receipts, newsletter suppression and attribution limits">
        {data.receipts.length > 0 ? (
          <Table head={<tr><th className={th}>When</th><th className={th}>Channel</th><th className={th}>Event</th><th className={th}>Detail</th></tr>}>
            {data.receipts.map((r, i) => (
              <tr key={`${r.deliveryId}-${r.at}-${i}`}>
                <td className={td}>{when(r.at)}</td>
                <td className={td}>{CHANNEL_SPECS[r.channel as keyof typeof CHANNEL_SPECS]?.label ?? r.channel}</td>
                <td className={td}>{r.event}{r.httpStatus ? ` (HTTP ${r.httpStatus})` : ""}</td>
                <td className={`${td} min-w-56 text-xs [overflow-wrap:anywhere]`}>{r.providerUrl ?? (Object.keys(r.detail).length ? JSON.stringify(r.detail).slice(0, 160) : "—")}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <p className="text-sm text-fg-muted">No receipt yet.</p>
        )}
        <p className="text-sm text-fg-muted">Receipts are kept when dispatch is paused, unsent work is cancelled or the feature is rolled back. Newsletter deliveries go only to confirmed subscribers who are not on the suppression list; the site keeps counts, never addresses.</p>
        <DistributionSuppressForm />
        <h5 className="font-semibold text-fg">What cannot be measured</h5>
        <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
          {ATTRIBUTION_LIMITS.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
