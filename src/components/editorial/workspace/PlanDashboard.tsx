import type {
  Count,
  PlanDashboard as Data,
} from "@/lib/editorial/plan-dashboard";

const DAY = (d: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    ...opts,
  });

function Figure({
  label,
  value,
  hint,
}: {
  label: string;
  value: number;
  hint: string;
}) {
  return (
    <div className="rounded-lg border border-line bg-surface p-3">
      <p className="text-xs text-fg-subtle">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">
        {value}
      </p>
      <p className="mt-0.5 text-xs text-fg-subtle">{hint}</p>
    </div>
  );
}

function Breakdown({
  title,
  rows,
  total,
}: {
  title: string;
  rows: Count[];
  total: number;
}) {
  return (
    <div className="rounded-lg border border-line bg-surface p-3">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      <ul className="mt-2 space-y-1.5">
        {rows.map((r) => (
          <li key={r.key || "none"} className="text-xs">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-fg-muted" title={r.label}>
                {r.label}
              </span>
              <span className="font-semibold tabular-nums text-fg">
                {r.count}
              </span>
            </div>
            <div
              aria-hidden="true"
              className="mt-0.5 h-1.5 rounded-full bg-surface-sunken"
            >
              <div
                className="h-1.5 rounded-full bg-accent"
                style={{
                  width: `${Math.max(4, Math.round((r.count / Math.max(1, total)) * 100))}%`,
                }}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Calendar → Plan → the dashboard under the plan (D-330, the owner, Dec 15: "add dashboard below with more information
 * of planned and published things"). It counts the dated items of the week or month on show: published, still to come,
 * past their date, by status, category and source, each day's published and planned items, and the days ahead with
 * nothing planned. Real counts only.
 */
export function PlanDashboard({
  data,
  period,
}: {
  data: Data;
  period: "week" | "month";
}) {
  const max = Math.max(1, ...data.perDay.map((d) => d.published + d.other));
  return (
    <section aria-labelledby="plan-dash-h" className="mb-8">
      <h2 id="plan-dash-h" className="mb-3 text-lg font-semibold text-fg">
        This {period} at a glance
      </h2>
      {data.total === 0 ? (
        <p className="rounded-lg border border-line bg-surface p-4 text-sm text-fg-muted">
          Nothing is dated this {period}.
        </p>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Figure
              label="Dated"
              value={data.total}
              hint={`Items with a date this ${period}`}
            />
            <Figure
              label="Published"
              value={data.published}
              hint="Already live"
            />
            <Figure
              label="Still to come"
              value={data.upcoming}
              hint="Dated today or later"
            />
            <Figure
              label="Past their date"
              value={data.overdue}
              hint="Not published, date gone"
            />
          </div>

          <div className="rounded-lg border border-line bg-surface p-3">
            <h3 className="text-sm font-semibold text-fg">
              Published and planned by day
            </h3>
            <ul className="mt-2 space-y-1">
              {data.perDay.map((d) => {
                const n = d.published + d.other;
                return (
                  <li
                    key={d.date}
                    className="grid grid-cols-[6.5rem_1fr_3.5rem] items-center gap-2 text-xs"
                  >
                    <span className="whitespace-nowrap text-fg-muted">
                      {DAY(d.date, {
                        weekday: "short",
                        day: "numeric",
                        month: "short",
                      })}
                    </span>
                    <span
                      aria-hidden="true"
                      className="flex h-2.5 overflow-hidden rounded-full bg-surface-sunken"
                    >
                      <span
                        className="bg-success"
                        style={{ width: `${(d.published / max) * 100}%` }}
                      />
                      <span
                        className="bg-info"
                        style={{ width: `${(d.other / max) * 100}%` }}
                      />
                    </span>
                    <span
                      className="text-right tabular-nums text-fg-muted"
                      aria-label={`${d.published} published, ${d.other} planned`}
                    >
                      {n ? `${d.published} / ${n}` : "–"}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 flex flex-wrap gap-x-3 text-xs text-fg-subtle">
              <span className="flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-success"
                />{" "}
                Published
              </span>
              <span className="flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-info"
                />{" "}
                Planned, not live yet
              </span>
              <span>Right: published / all dated that day.</span>
            </p>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <Breakdown
              title="By status"
              rows={data.byStage}
              total={data.total}
            />
            <Breakdown
              title="By category"
              rows={data.byCategory}
              total={data.total}
            />
            <Breakdown
              title="By source"
              rows={data.bySource}
              total={data.total}
            />
          </div>

          <div className="rounded-lg border border-line bg-surface p-3">
            <h3 className="text-sm font-semibold text-fg">
              Days ahead with nothing planned
            </h3>
            {data.gaps.length ? (
              <p className="mt-1 text-xs text-fg-muted">
                {data.gaps
                  .map((d) =>
                    DAY(d, {
                      weekday: "short",
                      day: "numeric",
                      month: "short",
                    }),
                  )
                  .join(", ")}
              </p>
            ) : (
              <p className="mt-1 text-xs text-fg-muted">
                Every day from today to the end of this {period} has something
                planned.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
