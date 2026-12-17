import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { brandHistory, type BrandVersionView } from "@/lib/lab-brand/service";
import { POSITIONS, type BrandSettings } from "@/lib/lab-brand/settings";

import { LabBrandEditor, LabBrandRollback, type EditableBrand } from "./LabBrandActions";

/**
 * Settings → AI & SEO → Lab → MOKS-Labs branding (KAN-197, D-430, D-431): the watermark every published piece of Lab
 * visual evidence carries, with live previews on light and dark frames at phone and desktop sizes, the saved versions
 * and rollback. Expandable like the other Lab sections; admins only (the settings page and its API are). Saving
 * changes no published copy: an approved asset is branded again from its private original with "rebrand".
 */

export type LabBrandData = { active: BrandVersionView | null; versions: BrandVersionView[]; defaults: BrandSettings; pipeline: string; activeVersion: number; error: string | null };

export async function loadLabBrand(): Promise<LabBrandData> {
  try {
    const h = await brandHistory();
    return { active: h.versions.find((v) => v.active) ?? null, versions: h.versions, defaults: h.defaults, pipeline: h.pipeline, activeVersion: h.active.version, error: null };
  } catch {
    return { active: null, versions: [], defaults: {} as BrandSettings, pipeline: "", activeVersion: 0, error: "The branding settings could not be read (is migration 0139 applied?)." };
  }
}

function Section({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
          <h4 id={id} className="font-semibold text-fg">{title}</h4>
          {aside}
        </summary>
        <div className="mt-3 space-y-3">{children}</div>
      </details>
    </Card>
  );
}

const editable = (s: BrandSettings): EditableBrand => ({ ...s, logo: s.logo ? { type: s.logo.type, sha256: s.logo.sha256 } : null });

export function LabBrandView({ data }: { data: LabBrandData }) {
  if (data.error) {
    return (
      <Card>
        <h4 id="lab-brand" className="mb-2 font-semibold text-fg">MOKS-Labs branding</h4>
        <p className="text-sm text-fg-muted">{data.error}</p>
      </Card>
    );
  }
  const live: EditableBrand = data.active ? data.active.settings : editable(data.defaults);
  const current = live;
  return (
    <Section id="lab-brand" title="MOKS-Labs branding" aside={<StatusPill status={current.enabled ? "ok" : "off"} label={current.enabled ? `on · version ${data.activeVersion}` : "paused"} />}>
      <p className="text-sm text-fg-muted">
        Every published screenshot, terminal capture, chart, diagram and GIF carries this mark; clips and recordings follow once the Lab Manager&apos;s video job is live. Originals stay private. Source code, raw logs and numbers are never marked. Saving changes no published copy: use &quot;Rebrand&quot; on an approved asset to regenerate it from its original.
      </p>
      <LabBrandEditor initial={live} defaults={editable(data.defaults)} positions={[...POSITIONS]} />
      {data.versions.length > 0 && (
        <Table head={<tr><th className={th}>Version</th><th className={th}>Saved</th><th className={th}>Settings</th><th className={th}></th></tr>}>
          {data.versions.map((v) => (
            <tr key={v.version}>
              <td className={td}>
                {v.version} {v.active && <StatusPill status="ok" label="active" />}
                <span className="block text-xs text-fg-subtle">{v.digest.slice(0, 12)}</span>
              </td>
              <td className={td}>
                {new Date(v.createdAt).toISOString().replace("T", " ").slice(0, 16)} UTC
                <span className="block text-xs text-fg-subtle">{v.createdBy}</span>
                {v.note && <span className="block text-xs text-fg-subtle">{v.note}</span>}
              </td>
              <td className={`${td} text-xs`}>
                {v.settings.enabled ? "on" : "paused"} · {v.settings.icon === "terminal" ? ">_ " : ""}{v.settings.text} · {v.settings.position} · {Math.round(v.settings.opacity * 100)}%{v.settings.attribution.enabled ? ` · ${v.settings.attribution.text}` : ""}{v.settings.logo ? " · logo" : ""}
              </td>
              <td className={td}>{!v.active && <LabBrandRollback version={v.version} />}</td>
            </tr>
          ))}
        </Table>
      )}
      <p className="text-xs text-fg-subtle">Pipeline {data.pipeline}. Changes are admin only and audit-logged.</p>
    </Section>
  );
}
