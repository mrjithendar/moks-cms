import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { fmtWhen, Section } from "@/components/seo/ui";
import { dataForSeoStatus } from "@/lib/seo-intel/dataforseo";
import { integrationsView } from "@/lib/seo-intel/queries";
import { getSeoSettings } from "@/lib/seo-intel/settings";
import { xStatus } from "@/lib/seo-intel/x-topics";
import { settingsHref } from "@/lib/settings-areas";

const pill = (s: string) => (s === "ok" || s === "connected" ? "ok" : s === "disconnected" || s === "not_configured" ? "not configured" : s === "stale" || s === "never_synced" || s === "no_data" ? "degraded" : "down");

/**
 * Settings → Integrations → Search Console & GA4: the service account, each property's state, sync health and the
 * optional Google services. Until D-154 this was one component with DataForSEO and X topic spikes, which now head their
 * own sections (DataForSeoStatus, XTopicSpikesStatus below).
 */
export async function GoogleConnection() {
  const d = await integrationsView();
  return (
    <>
      <Section
        title="Search Console and Google Analytics"
        description="Read with a service account. The key lives only in the cluster Secret (GOOGLE_SEO_SERVICE_ACCOUNT_JSON); it is never stored in the database or shown here. Setup: docs/seo/MANUAL_SETUP.md."
      >
        <ApiButton url="/api/admin/seo/integrations/test" label="Test connection" variant="primary" />
      </Section>
      <Section title="Credentials">
        <Card>
          <p className="flex flex-wrap items-center gap-2 text-sm text-fg">
            <StatusPill status={d.credentials.configured ? "configured" : "not configured"} />
            {d.credentials.configured ? <>Service account <code className="[overflow-wrap:anywhere]">{d.credentials.clientEmail}</code></> : "GOOGLE_SEO_SERVICE_ACCOUNT_JSON is not set."}
          </p>
          {d.credentials.error && <p className="mt-2 text-sm text-danger">{d.credentials.error}</p>}
          <p className="mt-2 text-xs text-fg-subtle">Add this email as a user on the Search Console property (Restricted is enough) and as a Viewer in GA4 Property access management.</p>
        </Card>
      </Section>
      <div className="grid gap-4 lg:grid-cols-2">
        {(["gsc", "ga4"] as const).map((p) => {
          const st = d.status[p];
          const row = d.integrations.find((i) => i.provider === p);
          return (
            <Card key={p}>
              <h3 className="flex items-center gap-2 font-semibold text-fg">{p === "gsc" ? "Search Console" : "Google Analytics 4"} <StatusPill status={pill(st.state === "no_data" ? st.state : (row?.status ?? st.state))} /></h3>
              <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                <dt className="text-fg-subtle">Property</dt><dd className="[overflow-wrap:anywhere]">{(p === "gsc" ? d.gscProperty : d.ga4PropertyId) || "not set (Settings or SEO_GSC_PROPERTY / SEO_GA4_PROPERTY_ID)"}</dd>
                {p === "gsc" && <><dt className="text-fg-subtle">Search types</dt><dd>{d.searchTypes.join(", ")}</dd></>}
                {p === "ga4" && <><dt className="text-fg-subtle">Time zone</dt><dd>{row?.timeZone ?? "learned on first test or sync"}</dd></>}
                <dt className="text-fg-subtle">Verified</dt><dd>{fmtWhen(row?.lastVerifiedAt ?? null)}</dd>
                <dt className="text-fg-subtle">Last good sync</dt><dd>{fmtWhen(st.lastSuccessAt)}</dd>
                <dt className="text-fg-subtle">Latest data</dt><dd>{st.latestDate ?? "none"}</dd>
              </dl>
              <p className="mt-3 text-sm text-fg-muted">{st.message}</p>
              {row?.lastError && <p className="mt-2 text-sm text-danger [overflow-wrap:anywhere]">Last error: {row.lastError}</p>}
            </Card>
          );
        })}
      </div>
      <Section title="Optional services" description="Off by default. Neither is a paid service at this site's volume, but both stay off until enabled in Settings.">
        <Card>
          <ul className="space-y-2 text-sm">
            <li><strong>URL Inspection API</strong>: {d.urlInspection.enabled ? `on (up to ${d.urlInspection.dailyLimit} URLs/day)` : "off"}. Results are Google&apos;s last-known state, not a live indexing guarantee. Needs Full user permission on the property.</li>
            <li><strong>PageSpeed Insights / CrUX</strong>: {d.pageSpeed.enabled ? "on" : "off"}; API key {d.pageSpeed.keyConfigured ? "set" : "not set"} (PAGESPEED_API_KEY).</li>
          </ul>
        </Card>
      </Section>
    </>
  );
}

/** Settings → Integrations → DataForSEO: whether the credentials are set, spend this month, and each job's last run. */
export async function DataForSeoStatus() {
  const settings = await getSeoSettings();
  const dfs = await dataForSeoStatus(settings);
  const dfsJobs = [
    ["dataforseo_keywords", "Volume and difficulty", settings.dataforseo.keywordMetrics.enabled],
    ["serp_ranks", "Live Google ranks (tracked keywords)", settings.dataforseo.rankTracking.enabled],
    ["backlinks", "Backlinks", settings.dataforseo.backlinks.enabled],
  ] as const;
  return (
    <>
      <Section
        title="DataForSEO"
        description="Pay as you go: search volume and keyword difficulty, live Google rankings and backlinks. Credentials live only in the cluster Secret (DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD); the switches, market and monthly cap are below. Setup: docs/seo/DATAFORSEO.md."
      >
        <Card>
          <p className="flex flex-wrap items-center gap-2 text-sm text-fg">
            <StatusPill status={!dfs.credentials ? "not configured" : dfs.enabled ? "ok" : "degraded"} />
            {!dfs.credentials ? "DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD are not set." : dfs.enabled ? "On." : "Credentials set; switched off below."}
            <span className="text-fg-muted">This month: ${dfs.spentUsd.toFixed(2)} of ${dfs.budgetUsd} cap.</span>
          </p>
          <ul className="mt-3 grid gap-2 text-sm">
            {dfsJobs.map(([job, label, on]) => {
              const last = dfs.lastRuns.find((r) => r.job_type === job);
              return (
                <li key={job} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>{label}</strong>: {on ? "on" : "off"}
                    {last && <span className="text-fg-subtle"> · last run {last.status} {fmtWhen(last.finished_at)}{last.error ? ` (${last.error.slice(0, 120)})` : ""}</span>}
                  </span>
                  {dfs.enabled && dfs.credentials && on && <ApiButton url="/api/admin/seo/dataforseo/run" body={{ job }} label="Run now" />}
                </li>
              );
            })}
          </ul>
        </Card>
      </Section>
    </>
  );
}

/** Editorial → Editorial Settings → Discovery → Topic Discovery → X topic spikes: the latest counts, the last run and Run now. */
export async function XTopicSpikesStatus() {
  const settings = await getSeoSettings();
  const x = await xStatus(settings);
  return (
    <>
      <Section
        title="X topic spikes"
        description={
          <>
            Once a day, how many posts on X matched each of your topics (X API, billed per request), and a calendar idea when one jumps. The bearer token is in <a className="text-accent-text underline" href={settingsHref("x-api")}>Integrations → X API</a>; the topics, the hour, the spike ratio and the monthly cap are below. Setup: docs/seo/X_TOPICS.md.
          </>
        }
      >
        <Card>
          <p className="flex flex-wrap items-center gap-2 text-sm text-fg">
            <StatusPill status={!x.token ? "not configured" : x.enabled && x.topics ? "ok" : "degraded"} />
            {!x.token ? "No bearer token yet." : !x.enabled ? "Token set; switched off below." : !x.topics ? "On, but no topics are set." : `On: ${x.topics} topic${x.topics === 1 ? "" : "s"}, ${x.hourUtc === null ? "no scheduled hour (Run now only)" : `daily at ${String(x.hourUtc).padStart(2, "0")}:00 UTC`}, ${x.spikeRatio === null ? "no spike ratio (no calendar ideas)" : `spike at ${x.spikeRatio}× the usual`}.`}
            <span className="text-fg-muted">This month: {x.used} request{x.used === 1 ? "" : "s"}{x.cap === null ? " (no cap)" : ` of ${x.cap}`}.</span>
          </p>
          {x.lastRun && (
            <p className="mt-2 text-sm text-fg-subtle [overflow-wrap:anywhere]">
              Last run {x.lastRun.status} {fmtWhen(x.lastRun.finished_at)}
              {x.lastRun.error ? ` (${x.lastRun.error.slice(0, 200)})` : ""}
              {x.lastFlowRun && (
                <>
                  {" · "}
                  <a className="text-accent-text underline" href={`/admin/crewai/runs/${x.lastFlowRun.id}`}>
                    View CrewAI run log
                  </a>
                </>
              )}
            </p>
          )}
          {!x.lastRun && x.lastFlowRun && (
            <p className="mt-2 text-sm text-fg-subtle">
              Latest CrewAI run: {x.lastFlowRun.status}{" "}
              <a className="text-accent-text underline" href={`/admin/crewai/runs/${x.lastFlowRun.id}`}>
                View run log
              </a>
            </p>
          )}
          {x.enabled && x.token && x.topics > 0 && (
            <div className="mt-3">
              <ApiButton
                url="/api/admin/seo/x-topics/run"
                label="Run now"
                followHref
                confirm={`Send ${x.topics} request(s) to X now? This month so far: ${x.used}${x.cap === null ? "" : ` of ${x.cap}`}.`}
              />
            </div>
          )}
        </Card>
        {x.latest.length > 0 && (
          <div className="mt-3">
            <Table
              head={
                <tr>
                  <th className={th}>Topic</th>
                  <th className={th}>Day (UTC)</th>
                  <th className={th}>Posts</th>
                  <th className={th}>Usual a day</th>
                  <th className={th}>Ratio</th>
                </tr>
              }
            >
              {x.latest.map((r) => (
                <tr key={r.topic}>
                  <td className={td}>
                    <span className="font-medium text-fg">{r.topic}</span> {r.spike && <StatusPill status="spike" />}
                    {r.query !== r.topic && <div className="text-xs text-fg-subtle [overflow-wrap:anywhere]">{r.query}</div>}
                  </td>
                  <td className={td}>{r.day}</td>
                  <td className={`${td} tabular-nums`}>{r.posts.toLocaleString("en")}</td>
                  <td className={`${td} tabular-nums`}>{r.baseline === null ? "–" : r.baseline.toLocaleString("en")}</td>
                  <td className={`${td} tabular-nums`}>{r.ratio === null ? "–" : `${r.ratio}×`}</td>
                </tr>
              ))}
            </Table>
          </div>
        )}
      </Section>
    </>
  );
}
