import Link from "next/link";
import { AdminHeader, Card, Table, td, th } from "@/components/admin/ui";
import { CalendarViews } from "@/components/editorial/CalendarViews";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass } from "@/components/ui/form";
import { feedbackSummary, type Group, type OutcomeWindow } from "@/lib/editorial/feedback";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { settingsHref } from "@/lib/settings-areas";

export const metadata = { title: "Editorial results" };
export const dynamic = "force-dynamic";

const SOURCE_LABEL: Record<string, string> = { x_trend: "X trend", x_search: "X search", news: "News", gsc_gap: "Search Console gap", content_idea: "Content idea", discovery: "Discovery", manual: "Added by a person" };
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const n = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? "—" : v.toLocaleString("en-GB", { maximumFractionDigits: d }));
const date = (iso: string, tz: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric" });

function Window({ w }: { w: OutcomeWindow | null }) {
  if (!w) return <span className="text-fg-subtle">not yet</span>;
  return (
    <span className="whitespace-nowrap tabular-nums">
      {n(w.clicks)} clicks · {n(w.impressions)} impr.
      {w.position !== null && ` · pos ${n(w.position, 1)}`}
      {w.sessions !== null && ` · ${n(w.sessions)} sessions`}
    </span>
  );
}

function Groups({ title, groups, label }: { title: string; groups: Group[]; label: (k: string) => string }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-fg">{title}</h3>
      <Table
        head={
          <tr>
            <th className={th}>{title.replace(/^By /, "")}</th>
            <th className={th}>Articles</th>
            <th className={th}>Measured at 28 days</th>
            <th className={th}>Clicks (28 days, mean)</th>
            <th className={th}>Impressions (mean)</th>
            <th className={th}>Position (mean)</th>
            <th className={th}>Predicted score (mean)</th>
          </tr>
        }
      >
        {groups.map((g) => (
          <tr key={g.key}>
            <td className={td}>{label(g.key)}</td>
            <td className={`${td} tabular-nums`}>{g.articles}</td>
            <td className={`${td} tabular-nums`}>{g.measured}</td>
            <td className={`${td} tabular-nums`}>{n(g.clicks28, 1)}</td>
            <td className={`${td} tabular-nums`}>{n(g.impressions28)}</td>
            <td className={`${td} tabular-nums`}>{n(g.position28, 1)}</td>
            <td className={`${td} tabular-nums`}>{pct(g.predicted)}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

/** Editorial calendar → Results (D-156): what calendar articles achieved against what was predicted, and the topic model. */
export default async function ResultsPage() {
  const tz = editorialTimeZone();
  const s = await feedbackSummary();
  const active = s.models.find((m) => m.active) ?? null;
  return (
    <>
      <AdminHeader
        title="Editorial results"
        description="What each published calendar article achieved in Search Console and GA4 at 7, 28 and 56 days, against the score its topic had when it was selected. The topic model learns from these numbers."
        actions={
          <span className="flex flex-wrap gap-2">
            <Link href={settingsHref("topic-ranking")} className={buttonClass("ghost")}>
              Ranking settings
            </Link>
            <ApiButton url="/api/admin/editorial/feedback/run" label="Measure and train now" confirm="Measure the calendar articles now and train the topic model? Nothing is changed or published." followHref />
          </span>
        }
      />
      <CalendarViews current="results" />
      <Card className="mb-6">
        <h2 className="text-base font-semibold text-fg">Predicted against measured</h2>
        <p className="mt-1 text-sm text-fg-muted">
          {s.agreement.rho === null
            ? `Not enough articles with a score and 28 days of data yet (${s.agreement.n}).`
            : `Rank correlation of the predicted score and 28-day clicks: ${s.agreement.rho.toFixed(2)} over ${s.agreement.n} articles (1 = the score ordered them exactly as they performed, 0 = no relation).`}{" "}
          Search Console synced through {s.syncedThrough.gsc ?? "never"}; GA4 {s.syncedThrough.ga4 ?? "not connected"}. A window is recorded only once the data covers its last day.
        </p>
        <p className="mt-2 text-sm text-fg-muted">
          {active
            ? `Topic model v${active.version} is active (${active.nSamples} articles). ${active.note ?? ""}`
            : s.models.length
              ? `No topic model is active: ${s.models[0]!.note ?? "the latest did not beat your weights"}. Topics are scored with your weights.`
              : "No topic model yet: topics are scored with your weights."}{" "}
          The model is used only when Use the topic model is on in the ranking settings.
        </p>
      </Card>

      {s.rows.length === 0 ? (
        <Card>
          <p className="text-sm text-fg-muted">No calendar article has been published yet.</p>
        </Card>
      ) : (
        <div className="space-y-6">
          <Groups title="By source" groups={s.bySource} label={(k) => SOURCE_LABEL[k] ?? k} />
          <Groups title="By category" groups={s.byCategory} label={(k) => (k === "none" ? "No category" : k)} />
          <div>
            <h3 className="mb-2 text-sm font-semibold text-fg">Articles</h3>
            <Table
              head={
                <tr>
                  <th className={th}>Article</th>
                  <th className={th}>Published</th>
                  <th className={th}>Predicted</th>
                  <th className={th}>First 7 days</th>
                  <th className={th}>First 28 days</th>
                  <th className={th}>Days 29–56</th>
                </tr>
              }
            >
              {s.rows.map((r) => (
                <tr key={r.calendarId}>
                  <td className={`${td} min-w-56 [overflow-wrap:anywhere]`}>
                    {r.path ? (
                      <Link className="underline" href={r.path}>
                        {r.title}
                      </Link>
                    ) : (
                      r.title
                    )}
                    <span className="block text-xs text-fg-subtle">{[...(r.sourceKinds.length ? r.sourceKinds : [r.source ?? ""]).map((k) => SOURCE_LABEL[k] ?? k), r.category].filter(Boolean).join(" · ")}</span>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{date(r.publishedAt, tz)}</td>
                  <td className={`${td} whitespace-nowrap tabular-nums`}>
                    {pct(r.predicted)}
                    {r.method && r.method !== "weights" && <span className="block text-xs text-fg-subtle">{r.method}</span>}
                  </td>
                  <td className={td}>
                    <Window w={r.d7} />
                  </td>
                  <td className={td}>
                    <Window w={r.d28} />
                  </td>
                  <td className={td}>
                    <Window w={r.d56} />
                  </td>
                </tr>
              ))}
            </Table>
          </div>
          {s.models.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-fg">Topic models</h3>
              <Table
                head={
                  <tr>
                    <th className={th}>Version</th>
                    <th className={th}>Trained</th>
                    <th className={th}>Articles</th>
                    <th className={th}>Held-out AUC (model / weights)</th>
                    <th className={th}>Result</th>
                  </tr>
                }
              >
                {s.models.map((m) => (
                  <tr key={m.version}>
                    <td className={td}>
                      v{m.version}
                      {m.active && <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">active</span>}
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{date(m.createdAt, tz)}</td>
                    <td className={`${td} tabular-nums`}>{m.nSamples}</td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>
                      {n(m.metrics.auc_model, 3)} / {n(m.metrics.auc_weights, 3)}
                    </td>
                    <td className={`${td} min-w-56 [overflow-wrap:anywhere]`}>{m.note}</td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
