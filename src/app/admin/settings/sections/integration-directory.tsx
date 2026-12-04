import Link from "next/link";
import { IntegrationCard, IntegrationDirectoryView, type DirectoryCard, type DirectoryGroup } from "@/components/admin/IntegrationDirectory";
import { absoluteUrl } from "@/config/site";
import { categoriesUsing, CATEGORY_INTEGRATIONS, INTEGRATION_GROUP_INFO, INTEGRATIONS_CATALOGUE, integrationDef, type ConfigureLink, type IntegrationDef, type IntegrationGroup } from "@/lib/integration-catalogue";
import { HEALTH_LABEL, integrationHealth, type HealthState, type IntegrationHealth } from "@/lib/integration-health";
import { effectiveEnv } from "@/lib/runtime-settings";
import { SETTINGS_SUBGROUPS, settingsCategory, settingsCategoryHref, settingsHref, type SettingsCategoryId } from "@/lib/settings-areas";

/**
 * Settings → Integrations (D-154): the directory of every outside service (lib/integration-catalogue.ts) with its state
 * (lib/integration-health.ts), the status header at the top of each integration's own section, and the "Connections
 * used here" panel of the categories that use them. Nothing here reads or shows a credential: the catalogue says where
 * each is kept, the health module whether it is set.
 */

const BUCKET: Record<HealthState, DirectoryCard["bucket"]> = { ok: "connected", configured: "connected", "no check": "connected", off: "connected", degraded: "attention", down: "attention", "not configured": "unset" };

const hrefOf = (l: ConfigureLink) => ("section" in l ? settingsHref(l.section) : l.href);

function cardOf(def: IntegrationDef, h: IntegrationHealth | undefined, env: Record<string, string | undefined>): DirectoryCard {
  const base = {
    id: def.id,
    name: def.name,
    description: def.description,
    credentials: def.credentials,
    access: def.access ?? null,
    docs: def.docs ?? null,
    configure: def.configure.map((l) => ({ label: l.label, href: hrefOf(l) })),
    usedBy: categoriesUsing(def.id).map((c) => ({ label: settingsCategory(c)!.label, href: settingsCategoryHref(c) })),
    webhook: def.webhook ? { url: absoluteUrl(def.webhook.path), secretSet: Boolean(env[def.webhook.secretEnv]?.trim()) } : null,
  };
  if (def.unavailable || !h) {
    return { ...base, status: "not available", bucket: "unavailable", detail: "", lastSuccessAt: null, lastTest: null, testable: false, facts: [], unavailable: def.unavailable ?? "Not available.", webhook: null };
  }
  return { ...base, status: HEALTH_LABEL[h.state], bucket: BUCKET[h.state], detail: h.detail, lastSuccessAt: h.lastSuccessAt, lastTest: h.lastTest, testable: h.testable, facts: h.facts ?? [], unavailable: null };
}

/** Settings → Integrations → All integrations. */
export default async function IntegrationDirectorySection() {
  const [health, env] = await Promise.all([integrationHealth(), effectiveEnv()]);
  const byId = new Map(health.map((h) => [h.id, h]));
  const groups: DirectoryGroup[] = SETTINGS_SUBGROUPS.integrations.map((g) => ({
    id: g.id,
    label: g.label,
    info: INTEGRATION_GROUP_INFO[g.id as IntegrationGroup],
    cards: INTEGRATIONS_CATALOGUE.filter((d) => d.group === g.id).map((d) => cardOf(d, byId.get(d.id), env)),
  }));
  return <IntegrationDirectoryView groups={groups} />;
}

/** The integrations a section of Integrations configures first (its catalogue entries whose primary link it is). */
export const integrationsOfSection = (section: string) => INTEGRATIONS_CATALOGUE.filter((d) => !d.unavailable && d.configure[0] && "section" in d.configure[0] && d.configure[0].section === section);

/**
 * At the top of an integration's own section: its state, last check and Test, so a change can be checked where it is
 * made. Checked fresh (not from the directory's short memo).
 */
export async function IntegrationHeader({ section }: { section: string }) {
  const defs = integrationsOfSection(section);
  if (!defs.length) return null;
  const [health, env] = await Promise.all([integrationHealth(defs.map((d) => d.id), { fresh: true }), effectiveEnv()]);
  const byId = new Map(health.map((h) => [h.id, h]));
  return (
    <section aria-label="Connection status" className="space-y-3">
      <ul className={`grid grid-cols-[minmax(0,1fr)] gap-3 ${defs.length > 1 ? "xl:grid-cols-2" : ""}`}>
        {defs.map((d) => (
          <li key={d.id} className="min-w-0">
            <IntegrationCard card={cardOf(d, byId.get(d.id), env)} compact />
          </li>
        ))}
      </ul>
      <p className="text-xs text-fg-subtle">
        <Link className="link" href={settingsHref("integration-directory")}>
          All integrations
        </Link>{" "}
        · Credentials saved here are encrypted and never shown again.
      </p>
    </section>
  );
}

const DOT: Record<HealthState, string> = {
  ok: "bg-emerald-500",
  configured: "bg-sky-500",
  degraded: "bg-amber-500",
  down: "bg-red-500",
  "not configured": "bg-slate-400",
  off: "bg-slate-400",
  "no check": "bg-slate-400",
};

/**
 * "Connections used here", at the top of a category that uses integrations (CATEGORY_INTEGRATIONS): each with its
 * state, linking to where it is configured in Integrations. The category refers to them and holds no credentials.
 * Never throws: a failure leaves the panel out, never the section.
 */
export async function IntegrationReferences({ category }: { category: SettingsCategoryId }) {
  const ids = CATEGORY_INTEGRATIONS[category];
  if (!ids?.length) return null;
  let rows: IntegrationHealth[];
  try {
    rows = await integrationHealth(ids);
  } catch {
    return null;
  }
  return (
    <section aria-labelledby="connections-used-h" className="rounded-xl border border-line bg-surface p-3 shadow-xs sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="connections-used-h" className="text-sm font-semibold text-fg">
          Connections used here
        </h2>
        <Link className="link text-sm" href={settingsHref("integration-directory")}>
          Manage in Integrations
        </Link>
      </div>
      <ul className="mt-2 flex flex-wrap gap-2">
        {rows.map((r) => {
          const def = integrationDef(r.id)!;
          return (
            <li key={r.id} className="min-w-0 max-w-full">
              <Link
                href={def.configure[0] ? hrefOf(def.configure[0]) : settingsHref("integration-directory")}
                title={r.detail}
                className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border border-line-strong bg-surface px-3 py-1 text-sm text-fg transition-colors hover:bg-surface-muted"
              >
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${DOT[r.state]}`} />
                <span className="min-w-0 truncate">{def.name}</span>
                <span className="shrink-0 text-xs text-fg-subtle">{HEALTH_LABEL[r.state]}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
