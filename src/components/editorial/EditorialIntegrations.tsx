import Link from "next/link";
import { StatusPill } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { integrationStatuses, type IntegrationState } from "@/lib/editorial/integrations";
import { settingsHref } from "@/lib/settings-areas";

const PILL: Record<IntegrationState, string> = { ok: "ok", degraded: "degraded", down: "down", "not configured": "not configured" };

const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "never");

/**
 * Settings → Editorial calendar: the connection status of every service the AI & SEO features use (D-149), with when
 * each last worked, the last test and a Test button where a live check costs nothing.
 */
export async function EditorialIntegrations({ timeZone }: { timeZone: string }) {
  const rows = await integrationStatuses();
  return (
    <section aria-labelledby="integrations-h" className="mb-6 rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5">
      <h2 id="integrations-h" className="text-base font-semibold text-fg">
        Service status
      </h2>
      <p className="mt-1 text-sm text-fg-muted">The services the editorial automation depends on: their state, when each last worked, and a live test. Open one to change its settings.</p>
      <ul className="mt-3 divide-y divide-line">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <Link className="font-medium text-fg hover:underline" href={settingsHref(r.section)}>
                  {r.label}
                </Link>
                <StatusPill status={PILL[r.state]} />
              </p>
              <p className="text-sm text-fg-muted [overflow-wrap:anywhere]">{r.detail}</p>
              <p className="text-xs text-fg-subtle">
                Last worked: {when(r.lastSuccessAt, timeZone)}
                {r.lastTest && (
                  <>
                    {" · "}Last test {when(r.lastTest.at, timeZone)}: {r.lastTest.ok ? "passed" : "failed"} ({r.lastTest.detail})
                  </>
                )}
              </p>
            </div>
            {r.testable && <ApiButton url="/api/admin/editorial/integrations/test" body={{ id: r.id }} label="Test" />}
          </li>
        ))}
      </ul>
    </section>
  );
}
