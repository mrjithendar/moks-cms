import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { PROVIDER_LABEL, PROVIDERS } from "@/lib/indexing/config";
import type { IndexingProtectionData } from "@/lib/indexing/view";
import { IndexingDecision, IndexingRequestForm, IndexingSwitches } from "./IndexingActions";

/**
 * Settings → AI & SEO → IndexNow → Indexing protection (KAN-221, D-426): expandable sections under the IndexNow card
 * (no new page or tab), admins only (the settings page is). The approval queue, its switches, receipts kept apart from
 * the indexing state Search Console observed, and the indexing audit's pages and fixes. No key is shown.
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
const STATUS_PILL: Record<string, string> = { pending_approval: "pending", approved: "ok", sending: "pending", retry: "pending", submitted: "ok", rejected: "down", failed: "down", cancelled: "off" };
const STATUS_LABEL: Record<string, string> = { pending_approval: "waiting for approval", approved: "approved", sending: "sending", retry: "retrying", submitted: "received (not indexing)", rejected: "rejected", failed: "failed", cancelled: "cancelled" };
const SEVERITY_PILL: Record<string, string> = { error: "down", warning: "pending", info: "unknown" };

export function IndexingProtectionView({ data }: { data: IndexingProtectionData }) {
  const { settings, overview, audit } = data;
  const paused = settings.paused || data.pausedByEnv;
  const pending = overview?.pending ?? [];
  const failing = (overview?.counts.failed ?? 0) + (overview?.counts.rejected ?? 0);
  return (
    <div className="space-y-4" data-testid="indexing-protection">
      <Section
        id="indexing-queue"
        title={`Indexing protection: submissions (${pending.length} waiting for approval)`}
        aside={<StatusPill status={paused ? "off" : failing ? "down" : "ok"} label={paused ? "paused" : !data.sendingEnabled ? "not production" : failing ? `${failing} failed or rejected` : "approval required"} />}
      >
        <p className="text-sm text-fg-muted">
          Requests to tell search engines about a page wait here until an admin approves them. Each URL is checked when it is requested and again just before it is sent: only public, published, canonical pages of this site go out; drafts, private, noindex, redirected, deleted and duplicate URLs are refused with the reason, and a private URL never leaves the site. A provider&apos;s answer is a receipt that it received the URL, not that the page is indexed; indexing is shown only from Search Console&apos;s URL Inspection.
        </p>
        <p className="text-xs text-fg-subtle">
          {PROVIDERS.map((p) => `${PROVIDER_LABEL[p]}: ${data.providers[p].configured ? `on, ${data.providers[p].usedLast24h} of ${data.providers[p].dailyQuota} a day used` : data.providers[p].why ?? "off"}`).join(" · ")}.
          {" "}Throttled and failed sends are retried with growing waits; rejected ones are not.
          {data.pausedByEnv && " Paused by INDEXING_SUBMISSIONS_PAUSED in the deployment."}
          {!data.sendingEnabled && " This is not the production site (SEO_SUBMISSION_ENABLED), so nothing is sent."}
          {" "}Automatic submissions on publish and edit: {settings.routeAutoSubmissions ? "wait for approval here." : "sent without approval, as before (the owner's choice)."}
        </p>
        <IndexingSwitches paused={settings.paused} routeAutoSubmissions={settings.routeAutoSubmissions} />
        {data.error && <p className="text-sm text-fg-muted">{data.error}</p>}
        {pending.length > 0 && (
          <>
            <Table head={<tr><th className={th}>URL</th><th className={th}>Provider</th><th className={th}>Requested</th><th className={th}>Decide</th></tr>}>
              {pending.map((r) => (
                <tr key={r.id}>
                  <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>
                    <span className="text-fg">{r.path}</span>
                    <span className="block text-xs text-fg-subtle">revision {r.revision} · {r.reason}</span>
                  </td>
                  <td className={td}>{PROVIDER_LABEL[r.provider]}</td>
                  <td className={td}>{r.requestedBy}<span className="block text-xs text-fg-subtle">{when(r.requestedAt)}</span></td>
                  <td className={td}><IndexingDecision ids={[r.id]} /></td>
                </tr>
              ))}
            </Table>
            {pending.length > 1 && <IndexingDecision ids={pending.map((r) => r.id)} label={`Approve all ${pending.length}`} />}
          </>
        )}
        {(overview?.active.length ?? 0) + (overview?.recent.length ?? 0) > 0 && (
          <Table head={<tr><th className={th}>URL</th><th className={th}>Provider</th><th className={th}>State</th><th className={th}>Approved</th></tr>}>
            {[...(overview?.active ?? []), ...(overview?.recent ?? [])].map((r) => (
              <tr key={r.id}>
                <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{r.path}</td>
                <td className={td}>{PROVIDER_LABEL[r.provider]}</td>
                <td className={td}>
                  <StatusPill status={STATUS_PILL[r.status] ?? "unknown"} label={STATUS_LABEL[r.status] ?? r.status} />
                  {(r.lastError || r.cancelledReason) && <span className="block text-xs text-fg-subtle">{r.cancelledReason ?? r.lastError}</span>}
                  {r.status === "retry" && <span className="block text-xs text-fg-subtle">next try {when(r.nextAttemptAt)} (attempt {r.attempts})</span>}
                </td>
                <td className={td}>{r.approvedBy ?? "—"}<span className="block text-xs text-fg-subtle">{when(r.approvedAt)}</span></td>
              </tr>
            ))}
          </Table>
        )}
        <details>
          <summary className="cursor-pointer text-sm text-fg">Request a submission</summary>
          <div className="mt-3">
            <IndexingRequestForm />
          </div>
        </details>
      </Section>
      <Section id="indexing-receipts" title={`Receipts and indexing state (${overview?.receipts.length ?? 0} recent receipts)`}>
        <p className="text-sm text-fg-muted">
          Receipts are what each search engine answered to a submission. They are kept apart from the indexing state, which only Search Console&apos;s URL Inspection sets: indexed {overview?.states.indexed ?? 0}, not indexed {overview?.states.not_indexed ?? 0}, unknown {overview?.states.unknown ?? 0} page(s).
        </p>
        {(overview?.receipts.length ?? 0) > 0 && (
          <Table head={<tr><th className={th}>URL</th><th className={th}>Provider</th><th className={th}>Answer</th><th className={th}>Received</th></tr>}>
            {overview!.receipts.map((r) => (
              <tr key={r.id}>
                <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{r.url}</td>
                <td className={td}>{PROVIDER_LABEL[r.provider] ?? r.provider}</td>
                <td className={td}>{r.outcome}{r.httpStatus ? ` (HTTP ${r.httpStatus})` : ""}{r.detail && <span className="block text-xs text-fg-subtle">{r.detail}</span>}</td>
                <td className={td}>{when(r.receivedAt)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Section>
      <Section id="indexing-audit" title={`Indexing audit: pages and fixes (${audit?.rows.length ?? 0})`} aside={<StatusPill status={!audit ? "unknown" : audit.rows.some((r) => r.severity === "error") ? "down" : audit.rows.length ? "pending" : "ok"} label={!audit ? "no scan yet" : `${audit.rows.filter((r) => r.severity === "error").length} errors`} />}>
        <p className="text-sm text-fg-muted">
          From the latest technical SEO audit ({audit ? `${audit.pages} pages, ${when(audit.finishedAt)}` : "none yet; Scan now on the Site audit page runs one, and the weekly schedule runs it automatically"}): broken links, canonical loops, chains and redirects, malformed structured data, noindex conflicts and redirect chains, each with the page and the fix. The audit crawls only this site, at the crawler settings&apos; rate. Fixes go through the post editor or Admin → Redirects, so every change is a reviewed revision.
        </p>
        {audit && audit.rows.length > 0 && (
          <Table head={<tr><th className={th}>Page</th><th className={th}>Problem</th><th className={th}>Fix</th></tr>}>
            {audit.rows.slice(0, 100).map((r, i) => (
              <tr key={`${r.check}-${r.url}-${i}`}>
                <td className={`${td} min-w-32 [overflow-wrap:anywhere]`}>
                  <span className="text-fg">{r.page}</span>
                  <span className="block"><StatusPill status={SEVERITY_PILL[r.severity] ?? "unknown"} label={r.check.replace(/_/g, " ")} /></span>
                </td>
                <td className={td}>{r.problem}</td>
                <td className={td}>{r.fix}{r.fixHref && <a href={r.fixHref} className="link mt-1 block text-xs">Open the redirect manager</a>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Section>
    </div>
  );
}
