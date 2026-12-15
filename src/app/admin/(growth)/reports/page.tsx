import Link from "@/components/admin/AdminLink";
import { FilterFold } from "@/components/admin/FilterFold";
import { AdminHeader, Card, Table, td, th } from "@/components/admin/ui";
import { EmailButton } from "@/components/crewai/reports/EmailButton";
import { ReportStatus } from "@/components/crewai/reports/ReportClient";
import { CATEGORY_SHORT, duration, kb } from "@/components/crewai/reports/labels";
import { ApiButton } from "@/components/seo/ApiButton";
import { Empty, fmtWhen } from "@/components/seo/ui";
import { buttonClass } from "@/components/ui/form";
import { CATEGORIES } from "@/lib/reports/catalog";
import { listDeliveries } from "@/lib/reports/email";
import { PRESETS } from "@/lib/reports/ranges";
import { listReports } from "@/lib/reports/service";
import { REPORT_STATUSES } from "@/lib/reports/types";
import { listPerformanceReports } from "@/lib/seo-intel/performance/reports";
import { getSeoSettings } from "@/lib/seo-intel/settings";

export const metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

const PAGE = 25;
const AUDIT_LABEL = { seo_strategy: "SEO strategy", content_performance: "Content performance audit" } as const;
const pick = (v: string | undefined, ok: readonly string[]) => (v && ok.includes(v) ? v : "");
const day = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");

/**
 * SEO Intelligence → Reports (D-312): every report of the site in one list, the weekly and monthly SEO briefings and
 * the reports made on any dates (D-102), searchable and filterable, with their files, cost and email; and the history
 * of every report email. It took in the CrewAI console's report library (/admin/crewai/reports, which lists the same
 * reports): its filters, paging and columns are here, and New report still opens /admin/crewai/reports/new.
 */
export default async function ReportsPage({ searchParams }: { searchParams?: Promise<Record<string, string | undefined>> } = {}) {
  const sp = (await searchParams) ?? {};
  const f = { q: (sp.q ?? "").trim().slice(0, 100), category: pick(sp.category, CATEGORIES.map((c) => c.key)), status: pick(sp.status, REPORT_STATUSES), type: pick(sp.type, [...Object.keys(PRESETS), "briefing"]), from: day(sp.from), to: day(sp.to) };
  const page = Math.max(1, Number(sp.page) || 1);
  const [{ items, total }, s, deliveries, audits] = await Promise.all([
    listReports({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), limit: PAGE, offset: (page - 1) * PAGE }),
    getSeoSettings(),
    listDeliveries(undefined, 30),
    listPerformanceReports({ limit: 20 }),
  ]);
  const { mailConfigured } = await import("@/lib/mail");
  const mail = await mailConfigured();
  const keep = (over: Record<string, string>) => `?${new URLSearchParams(Object.entries({ ...f, ...over }).filter(([, v]) => v) as [string, string][]).toString()}`;
  const filtered = Object.values(f).some(Boolean);
  const select = "min-h-9 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";
  const label = "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1 text-xs font-medium text-fg-muted";
  const typeName = (t: string) => (t === "briefing" ? "Weekly / monthly briefing" : (PRESETS[t as keyof typeof PRESETS] ?? t));
  const active = [
    ...(f.q ? [{ label: `Contains “${f.q}”`, href: keep({ q: "" }) }] : []),
    ...(f.category ? [{ label: `Category: ${CATEGORIES.find((c) => c.key === f.category)?.label ?? f.category}`, href: keep({ category: "" }) }] : []),
    ...(f.status ? [{ label: `Status: ${f.status}`, href: keep({ status: "" }) }] : []),
    ...(f.type ? [{ label: `Type: ${typeName(f.type)}`, href: keep({ type: "" }) }] : []),
    ...(f.from ? [{ label: `Made from ${f.from}`, href: keep({ from: "" }) }] : []),
    ...(f.to ? [{ label: `Made until ${f.to}`, href: keep({ to: "" }) }] : []),
  ];
  const emailLine = (
    <>
      Email: {mail ? "configured" : <>not configured (<Link className="link" href="/admin/settings/integrations?section=email">Settings → Integrations → Email delivery</Link>): nothing is sent until it is</>}.
      {" "}Briefings are sent automatically {s.reports.emailEnabled && s.reports.recipients.length ? `to ${s.reports.recipients.join(", ")}` : "to nobody (switch email on and add recipients)"}.
      {" "}Template, attachments, link lifetime and how long reports are kept: <Link className="link" href="/admin/settings/editorial?section=reports">Editorial → Editorial Settings → Publishing → Editorial Notifications → Reports</Link>.
    </>
  );
  return (
    <>
      {/* D-335: one main button and a menu of the others (four buttons filled a phone's first screen), the email
          details under "How this works" unless email is not set up, the filters folded on a phone. */}
      <AdminHeader
        title="Reports"
        description="Every report of the site, and the briefings it emails."
        about={<>
          <p>The weekly (last full Monday–Sunday) and monthly briefings compare with the previous period; a new report covers any dates and parts of the site, with the AI analysis, costs and an action plan. All are stored in R2 and downloaded through short-lived links.</p>
          {mail && <p>{emailLine}</p>}
        </>}
        actions={<>
          <Link className={buttonClass("primary", "sm")} href="/admin/crewai/reports/new">New report</Link>
          <details className="group relative">
            <summary className={`${buttonClass("secondary", "sm")} list-none cursor-pointer`}>
              More <span aria-hidden="true" className="ml-1 transition-transform group-open:rotate-180">⌄</span>
            </summary>
            <div role="group" aria-label="More report actions" className="mt-2 grid w-64 max-w-[calc(100vw-2rem)] gap-1 rounded-xl border border-line bg-surface p-2 shadow-lg sm:absolute sm:right-0 sm:z-30 sm:mt-1">
              <Link className={`${buttonClass("ghost", "sm")} justify-start`} href="/admin/crewai/reports/new?email=1">Generate and email</Link>
              <ApiButton url="/api/admin/seo/reports/generate" body={{ type: "weekly" }} label="Weekly briefing now" variant="ghost" />
              <ApiButton url="/api/admin/seo/reports/generate" body={{ type: "monthly" }} label="Monthly briefing now" variant="ghost" />
            </div>
          </details>
        </>}
      />
      {!mail && (
        <Card className="mb-6 border-warning-line bg-warning-soft">
          <p className="text-sm text-warning-strong">{emailLine}</p>
        </Card>
      )}
      <FilterFold active={active} clearHref="/admin/reports">
      <Card className="!p-4">
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter reports">
          <label className="grid min-w-48 flex-1 gap-1 text-xs font-medium text-fg-muted">Search<input type="search" name="q" defaultValue={f.q} placeholder="Title" className={select} /></label>
          <label className={label}>Category<select name="category" defaultValue={f.category} className={select}><option value="">Any category</option>{CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
          <label className={label}>Status<select name="status" defaultValue={f.status} className={select}><option value="">Any status</option>{REPORT_STATUSES.map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
          <label className={label}>Type<select name="type" defaultValue={f.type} className={select}><option value="">Any type</option>{Object.entries(PRESETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}<option value="briefing">Weekly / monthly briefing</option></select></label>
          <label className={label}>Made from<input type="date" name="from" defaultValue={f.from} className={select} /></label>
          <label className={label}>Made until<input type="date" name="to" defaultValue={f.to} className={select} /></label>
          <button type="submit" className={buttonClass("primary", "sm")}>Apply</button>
          {filtered && <Link className={buttonClass("ghost", "sm")} href="/admin/reports">Clear</Link>}
        </form>
      </Card>
      </FilterFold>
      {items.length ? (
        <>
          <Table stack="grid" head={<tr><th className={th}>Report</th><th className={th}>Status</th><th className={th}>Dates</th><th className={th}>Made</th><th className={th}>Time</th><th className={th}>Files</th><th className={th}>Email</th></tr>}>
            {items.map((r) => (
              <tr key={r.id}>
                <td className={td}>
                  <Link className="font-medium text-fg underline-offset-2 hover:underline" href={r.kind === "briefing" ? `/admin/reports/${r.id}` : `/admin/crewai/reports/${r.id}`}>{r.title}</Link>
                  <span className="mt-1 flex flex-wrap gap-1">
                    {(r.kind === "briefing" ? ["seo"] : r.categories.length === CATEGORIES.length ? ["site-wide"] : r.categories).slice(0, 6).map((c) => <span key={c} className="rounded bg-surface-sunken px-1.5 py-0.5 text-xs text-fg-muted">{c === "site-wide" ? "Site-wide" : (CATEGORY_SHORT[c] ?? c)}</span>)}
                    {r.kind === "console" && r.categories.length > 6 && r.categories.length < CATEGORIES.length && <span className="text-xs text-fg-subtle">+{r.categories.length - 6}</span>}
                  </span>
                </td>
                <td className={td}><ReportStatus status={r.status} />{r.status === "running" && r.progress.percent ? <span className="ml-1 text-xs text-fg-subtle">{r.progress.percent}%</span> : null}</td>
                <td data-phone-wide="" className={`${td} whitespace-nowrap`}>{r.start} – {r.end}<span className="block text-xs text-fg-subtle">{r.kind === "briefing" ? `${r.preset} briefing (${r.createdBy ? "manual" : "schedule"})` : (PRESETS[r.preset as keyof typeof PRESETS] ?? r.preset)}</span></td>
                <td className={`${td} whitespace-nowrap`}>{fmtWhen(r.createdAt)}<span className="block text-xs text-fg-subtle">{r.createdBy ?? "schedule"}</span></td>
                <td className={`${td} whitespace-nowrap`}>{duration(r.durationMs)}{r.llmCostUsd > 0 && <span className="block text-xs text-fg-subtle">LLM ${r.llmCostUsd.toFixed(r.llmCostUsd < 0.01 ? 4 : 2)}</span>}</td>
                <td data-phone-wide="" className={`${td} whitespace-nowrap`}>
                  {r.files.pdf ? <a className="underline" href={`/api/admin/crewai/reports/${r.id}/download?format=pdf`}>PDF</a> : <span className="text-fg-subtle">No PDF</span>}
                  {r.kind === "briefing" ? <> · <a className="underline" href={`/api/admin/seo/reports/${r.id}/csv`}>CSV</a></> : r.files.csv ? <> · <a className="underline" href={`/api/admin/crewai/reports/${r.id}/download?format=csv`}>CSV</a></> : null}
                  {r.bytes > 0 && <span className="block text-xs text-fg-subtle">{Object.keys(r.files).length} file(s) · {kb(r.bytes)}{r.summarized ? " · summary checked" : ""}</span>}
                </td>
                <td data-phone-wide="" className={td}>
                  {r.status === "completed" ? <EmailButton id={r.id} /> : <span className="text-xs text-fg-subtle">when finished</span>}
                  {r.emailedAt && <span className="mt-1 block text-xs text-fg-subtle">Last sent {fmtWhen(r.emailedAt)}</span>}
                </td>
              </tr>
            ))}
          </Table>
          <nav aria-label="Pages" className="mt-4 flex items-center justify-between text-sm text-fg-muted">
            <span>{(page - 1) * PAGE + 1}–{(page - 1) * PAGE + items.length} of {total}</span>
            <span className="flex gap-3">
              {page > 1 && <Link className="link" href={keep({ page: String(page - 1) })}>← Newer</Link>}
              {page * PAGE < total && <Link className="link" href={keep({ page: String(page + 1) })}>Older →</Link>}
            </span>
          </nav>
        </>
      ) : (
        <Empty>{filtered ? "No report matches these filters." : "No reports yet. New report or a briefing makes the first one."}</Empty>
      )}
      {/* The SEO strategy and content performance audits (D-182) store a report of their own; their recommendations
          are reviewed in Content opportunities → Recommendations. */}
      <details id="strategy-audits" className="group mt-8 border-t border-line pt-6">
        <summary className="cursor-pointer text-lg font-semibold text-fg">
          Strategy and performance audits <span className="text-sm font-normal text-fg-muted">({audits.total ? `${audits.total}` : "none yet"})</span>
        </summary>
        <p className="mt-1 mb-4 text-sm text-fg-muted">
          What the SEO strategy and content performance audit flows found, newest first. Their recommendations wait for you in <Link className="link" href="/admin/recommendations">Recommendations</Link>; open a run for its full output.
        </p>
        {audits.rows.length ? (
          <Table head={<tr><th className={th}>Audit</th><th className={th}>As of</th><th className={th}>Status</th><th className={th}>Recommendations</th><th className={th}>Made</th></tr>}>
            {audits.rows.map((a) => (
              <tr key={a.id}>
                <td className={td}>
                  {a.runId ? <Link className="underline" href={`/admin/crewai/runs/${a.runId}`}>{AUDIT_LABEL[a.kind]}</Link> : AUDIT_LABEL[a.kind]}
                  {a.windowDays != null && <span className="block text-xs text-fg-subtle">last {a.windowDays} days</span>}
                </td>
                <td className={`${td} whitespace-nowrap`}>{a.asOf ?? "—"}</td>
                <td className={td}><ReportStatus status={a.status} /></td>
                <td className={`${td} tabular-nums`}>{a.recommendations}</td>
                <td className={`${td} whitespace-nowrap`}>{fmtWhen(a.createdAt)}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty>No audit yet. The SEO strategy and Content performance audit flows add one each time they run.</Empty>}
      </details>
      {/* The history is a record to look up, not the page's work: one expandable section (no tab). */}
      <details id="email-history" className="group mt-8 border-t border-line pt-6">
        <summary className="cursor-pointer text-lg font-semibold text-fg">
          Email history <span className="text-sm font-normal text-fg-muted">({deliveries.length ? `the last ${deliveries.length}` : "none yet"})</span>
        </summary>
        <p className="mt-1 mb-4 text-sm text-fg-muted">Every report email: queued, sent, retried after a provider error, or failed with the reason.</p>
        {deliveries.length ? (
          <Table head={<tr><th className={th}>Report</th><th className={th}>Recipient</th><th className={th}>Status</th><th className={th}>How</th><th className={th}>Queued</th><th className={th}>Sent</th></tr>}>
            {deliveries.map((d) => (
              <tr key={d.id}>
                <td className={td}>{d.reportTitle}</td>
                <td className={td}>{d.recipient}</td>
                <td className={td}><ReportStatus status={d.status} />{d.error && <span className="mt-1 block text-xs text-danger">{d.error}</span>}</td>
                <td className={td}>{d.mode === "attachment" ? "PDF attached" : "Download link"}</td>
                <td className={td}>{fmtWhen(d.createdAt)}</td>
                <td className={td}>{d.sentAt ? fmtWhen(d.sentAt) : "—"}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty>No report has been emailed yet.</Empty>}
      </details>
    </>
  );
}
