import Link from "@/components/admin/AdminLink";
import { SettingsElsewhere } from "@/components/admin/SettingsParts";
import { AdminHeader, StatusPill, Table, td, th } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { FilterBar } from "@/components/seo/FilterBar";
import { Empty, fmtWhen, Section } from "@/components/seo/ui";
import { technicalSuggestions } from "@/lib/editorial/validation";
import { latestScan } from "@/lib/seo-intel/technical";
import { settingsHref } from "@/lib/settings-areas";

export const metadata = { title: "Technical health" };

const SEVERITIES = ["error", "warning", "info"] as const;

export default async function TechnicalPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const [d, fromTopics] = await Promise.all([latestScan({ severity: sp.severity, check: sp.check }), technicalSuggestions()]);
  // One chip per check, its issues across severities added up.
  const checks = d ? [...d.byCheck.reduce((m, b) => m.set(b.check, (m.get(b.check) ?? 0) + b.count), new Map<string, number>())].map(([check, count]) => ({ check, count })) : [];
  const link = (k: string, v?: string) => { const p = new URLSearchParams(Object.entries(sp).filter(([, x]) => x) as [string, string][]); if (v) p.set(k, v); else p.delete(k); return `?${p}`; };
  return (
    <>
      <AdminHeader
        title="Technical health"
        description="Weekly crawl of the public site (this host only, robots.txt honoured, ≤ 1 request/second by default, private paths skipped): robots.txt, sitemaps, status codes, redirects, canonicals, titles, meta descriptions, headings, alt text, JSON-LD (FAQPage matching the page, custom JSON-LD within the site's rules), Open Graph, viewport, indexability, broken links, orphans, title and description length, thin content, JavaScript-only text, slow responses, dead ends, click depth and AI-crawler access (robots.txt policy and a live request as each crawler). URL Inspection and PageSpeed are optional (Integrations)."
        actions={<ApiButton url="/api/admin/seo/technical/scan" label="Scan now" variant="primary" confirm="Queue a crawl of the public site now?" />}
      />
      {!d ? <Empty>No scan yet. &ldquo;Scan now&rdquo; queues one; the weekly schedule runs it automatically.</Empty> : (
        <>
          <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-fg-muted">Latest scan: <StatusPill status={d.scan.status === "succeeded" ? "ok" : d.scan.status === "running" ? "degraded" : "down"} /> started {fmtWhen(d.scan.startedAt)}, {d.scan.pagesCrawled} pages crawled.</p>
          {/* Severity and check as the standard filter bar (UI plan phase 5, D-336); the long check list is a drop-down on a phone. */}
          <FilterBar
            label="Filter the site audit"
            groups={[
              { label: "Severity", options: [{ label: "All", href: link("severity"), active: !sp.severity }, ...SEVERITIES.map((v) => ({ label: v[0]!.toUpperCase() + v.slice(1), href: link("severity", v), active: sp.severity === v }))] },
              ...(d.byCheck.length ? [{ label: "Check", options: [{ label: "All checks", href: link("check"), active: !sp.check }, ...checks.map((c) => ({ label: c.check.replace(/_/g, " "), href: link("check", c.check), active: sp.check === c.check, count: c.count }))] }] : []),
            ]}
          />
          <Section title={`${d.total} issues`}>
            {d.issues.length ? (
              <Table head={<tr><th className={th}>Severity</th><th className={th}>Check</th><th className={th}>URL</th><th className={th}>Finding</th></tr>}>
                {d.issues.map((i, n) => (
                  <tr key={n}>
                    <td className={td}><StatusPill status={i.severity === "error" ? "critical" : i.severity === "warning" ? "warning" : "info"} /></td>
                    <td className={td}>{i.check.replace(/_/g, " ")}</td>
                    <td className={`${td} max-w-xs min-w-48 [overflow-wrap:anywhere]`}>{i.url}</td>
                    <td className={`${td} min-w-48 [overflow-wrap:anywhere]`}>{i.message}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty>No issues for this filter.</Empty>}
          </Section>
        </>
      )}
      {fromTopics.length > 0 && (
        <Section id="topic-validation" title="From topic validation" description="Topics that were not added to the editorial calendar because two or more of your articles already rank for the same query and compete with each other. Decide which one should rank; approve or reject each in Recommendations.">
          <ul className="space-y-3">
            {fromTopics.map((r) => (
              <li key={r.id} className="rounded-xl border border-line bg-surface p-4 text-sm">
                <p className="text-fg [overflow-wrap:anywhere]">{r.problem}</p>
                <p className="mt-1 text-fg-muted">{r.proposedAction}</p>
                <p className="mt-2 text-xs text-fg-subtle">
                  {fmtWhen(r.createdAt)} ·{" "}
                  <Link className="underline" href="/admin/recommendations?category=cannibalization">
                    review in Recommendations
                  </Link>
                </p>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <SettingsElsewhere href={settingsHref("robots")}>The AI crawler policy and the extra robots.txt rules this audit checks are in Settings → AI & SEO → Robots.txt &amp; AI crawlers.</SettingsElsewhere>
    </>
  );
}
