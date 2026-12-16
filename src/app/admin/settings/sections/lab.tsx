import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { AgentError, labSettings, type LabSettingRow, type LabSettings } from "@/lib/seo-agent/client";
import { loadLabLive } from "@/lib/lab/status";
import { LabLiveView } from "./lab-status";

const value = (r: LabSettingRow) => (typeof r.value === "boolean" ? (r.value ? "on" : "off") : `${r.value}${r.unit && typeof r.value === "number" ? ` ${r.unit}` : ""}`);

function Code({ children }: { children: ReactNode }) {
  return <code className="text-xs [overflow-wrap:anywhere]">{children}</code>;
}

function Part({ id, title, source, children, aside }: { id: string; title: string; source?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h4 id={id} className="font-semibold text-fg">{title}</h4>
        {aside}
      </div>
      {source && <p className="mb-3 text-xs text-fg-subtle">Set in {source}</p>}
      {children}
    </Card>
  );
}

function SettingsTable({ rows, configmap }: { rows: LabSettingRow[]; configmap: string }) {
  return (
    <Table head={<tr><th className={th}>Setting</th><th className={th}>In effect</th><th className={th}>Set in</th></tr>}>
      {rows.map((r) => (
        <tr key={`${r.key}-${r.label}`}>
          <td className={td}>
            <span className="text-fg">{r.label}</span>
            {r.note && <span className="block text-xs text-fg-subtle">{r.note}</span>}
          </td>
          <td className={`${td} tabular-nums min-w-40 [overflow-wrap:anywhere]`}>{value(r)}</td>
          <td className={td}>
            {r.set === null ? (
              <span className="text-xs text-fg-subtle">worked out from the others</span>
            ) : (
              <>
                <Code>{r.key}</Code>
                <span className="block text-xs text-fg-subtle">{r.set ? `ConfigMap ${configmap}` : "not set: the code's default"}</span>
              </>
            )}
          </td>
        </tr>
      ))}
    </Table>
  );
}

function Cache({ cache }: { cache: LabSettings["cache"] }) {
  const m = cache.manifest;
  const files = m?.files ?? [];
  const onVolume = files.filter((f) => f.on_volume).length;
  const inR2 = files.filter((f) => f.in_r2).length;
  const skipped = Object.entries(m?.skipped ?? {});
  return (
    <Part
      id="lab-cache"
      title="Tool cache"
      source={<><Code>SEO_LAB_TOOL_CACHE_URL</Code>; mirrors: <Code>{cache.mirrors_setting.key}</Code> of {cache.mirrors_setting.where}</>}
      aside={<StatusPill status={m ? "ok" : cache.url ? "not available" : "off"} />}
    >
      {m ? (
        <>
          <p className="mb-3 text-sm text-fg-muted">
            {onVolume} of {files.length} files on its volume, {inR2} copied to R2. Mirrors on: {m.mirrors ? (m.mirrors.length ? m.mirrors.join(", ") : "none") : "not reported by this cache's version"}.
            {skipped.length > 0 && <> Skipped now: {skipped.map(([k, why]) => `${k} (${why})`).join("; ")}.</>}
          </p>
          <p className="mb-3 text-xs text-fg-subtle">
            With its mirror on, a run can also install Ubuntu packages (apt) and Homebrew formulae through the cache, besides the Python sets and npm tools listed above.
          </p>
          {files.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm text-fg">Files ({files.length})</summary>
              <div className="mt-2">
                <Table head={<tr><th className={th}>Tool</th><th className={th}>Version</th><th className={th}>Arch</th><th className={th}>On volume</th><th className={th}>In R2</th></tr>}>
                  {files.map((f) => (
                    <tr key={`${f.tool}-${f.version}-${f.arch}`}>
                      <td className={td}>{f.tool}</td>
                      <td className={td}>{f.version}</td>
                      <td className={td}>{f.arch}</td>
                      <td className={td}>{f.on_volume ? "yes" : "no"}</td>
                      <td className={td}>{f.in_r2 ? "yes" : "no"}</td>
                    </tr>
                  ))}
                </Table>
              </div>
            </details>
          )}
        </>
      ) : (
        <p className="text-sm text-fg-muted">
          {cache.error ?? "No answer."} A cache that scales to zero answers only while a lab run needs it; its contents show here when it is up.
        </p>
      )}
    </Part>
  );
}

/** The whole lab, read from the agent. Exported for the render test with a fixed answer. */
export function LabOverview({ lab }: { lab: LabSettings }) {
  const { tools, python_sets: sets, npm_tools: npm, emulators } = lab;
  return (
    <div className="space-y-4">
      {!lab.configured && (
        <p className="rounded-lg border border-warning-line bg-warning-soft p-3 text-sm text-warning-strong">
          Lab runs are not set up in this agent (no sandbox Job template), so drafts are not run in the lab. The lists below are what it would use.
        </p>
      )}
      <Part id="lab-limits" title="Limits and settings in effect" source={<>the seo-agent Deployment&apos;s environment (ConfigMap <Code>{lab.configmap}</Code>)</>}>
        <SettingsTable rows={lab.settings} configmap={lab.configmap} />
      </Part>
      <Part id="lab-tools" title={`Tools (${tools.items.length})`} source={<Code>{tools.source}</Code>}>
        <Table head={<tr><th className={th}>Tool</th><th className={th}>Version</th><th className={th}>Installed from</th><th className={th}>Fallbacks</th></tr>}>
          {tools.items.map((t) => (
            <tr key={t.name}>
              <td className={td}>
                <span className="text-fg">{t.name}</span>
                {t.provides.some((p) => p !== t.name) && <span className="block text-xs text-fg-subtle">{t.provides.join(", ")}</span>}
              </td>
              <td className={td}>{t.version}</td>
              <td className={td}>{t.install === "cache" ? "tool cache, when a command needs it" : "the lab image"}</td>
              <td className={td}>{t.fallbacks.length ? `${t.fallbacks.join(", ")} (${t.compat})` : "none"}</td>
            </tr>
          ))}
        </Table>
        <p className="mt-3 text-xs text-fg-subtle">
          Also in the image, from its Ubuntu packages: {tools.base_commands.join(", ")}. <code>python3</code> imports {tools.python_modules.join(", ") || "nothing extra"}.
        </p>
      </Part>
      <Part id="lab-python-sets" title={`Python sets (${sets.items.length})`} source={<Code>{sets.source}</Code>}>
        <p className="mb-3 text-sm text-fg-muted">Installed from the tool cache&apos;s PyPI mirror, hash-locked, when a command imports one of the modules or runs one of the commands.</p>
        <Table head={<tr><th className={th}>Set</th><th className={th}>Modules</th><th className={th}>Commands</th></tr>}>
          {sets.items.map((s) => (
            <tr key={s.name}>
              <td className={td}><span className="text-fg">{s.name}</span></td>
              <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{s.modules.join(", ") || "—"}</td>
              <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{s.commands.join(", ") || "—"}</td>
            </tr>
          ))}
        </Table>
      </Part>
      <Part id="lab-npm-tools" title={`npm tools (${npm.items.length})`} source={<><Code>{npm.source}</Code>, one folder per tool with its lock</>}>
        <Table head={<tr><th className={th}>Tool</th><th className={th}>Package</th><th className={th}>Commands and modules</th></tr>}>
          {npm.items.map((t) => (
            <tr key={t.name}>
              <td className={td}><span className="text-fg">{t.name}</span></td>
              <td className={td}>{t.package || "—"}</td>
              <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{[...t.commands, ...t.modules].join(", ") || "—"}</td>
            </tr>
          ))}
        </Table>
      </Part>
      <Cache cache={lab.cache} />
      <Part id="lab-pool" title="Shared emulator pool" source={<><Code>{emulators.pool.setting}</Code> (which are on); the list is <Code>{emulators.pool.source}</Code></>}>
        <Table head={<tr><th className={th}>Emulator</th><th className={th}>State</th><th className={th}>Runs waiting now</th><th className={th}>Fallback</th></tr>}>
          {emulators.pool.items.map((e) => (
            <tr key={e.name}>
              <td className={td}>
                <span className="text-fg">{e.name}</span>
                <span className="block text-xs text-fg-subtle">{e.service}</span>
              </td>
              <td className={td}><StatusPill status={e.enabled ? "configured" : "off"} /></td>
              <td className={`${td} tabular-nums`}>{e.demand}</td>
              <td className={td}>{e.fallback ? `${e.fallback.name} (${e.fallback.demand} waiting)` : "none"}</td>
            </tr>
          ))}
        </Table>
      </Part>
      <Part id="lab-sidecars" title="Sidecar emulators" source={<><Code>{emulators.sidecars.setting}</Code> (which are on); the list is <Code>{emulators.sidecars.source}</Code></>}>
        {emulators.sidecars.error && <p className="mb-3 text-sm text-danger">{emulators.sidecars.error}</p>}
        <Table head={<tr><th className={th}>Emulator</th><th className={th}>State</th><th className={th}>CPU / memory</th></tr>}>
          {emulators.sidecars.items.map((e) => (
            <tr key={e.name}>
              <td className={td}>
                <span className="text-fg">{e.name}</span>
                <span className="block text-xs text-fg-subtle">{e.about}</span>
              </td>
              <td className={td}><StatusPill status={e.enabled ? "configured" : "off"} /></td>
              <td className={td}>{[e.cpu, e.memory].filter(Boolean).join(" / ") || "—"}</td>
            </tr>
          ))}
        </Table>
        <p className="mt-3 text-xs text-fg-subtle">
          Runs waiting now, by service: {Object.entries(emulators.demand).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}.
        </p>
      </Part>
    </div>
  );
}

/**
 * Settings → AI & SEO → Lab (D-266, KAN-108): what the fact-check lab can run and the settings it runs with, from the
 * agent's GET /internal/lab/settings. Read-only: every value is in Git (the tool lists in seo-agent/, the environment in
 * the site repository's ConfigMap seo-agent-config), and each row says where.
 */
export default async function LabSection() {
  let lab: LabSettings | null = null;
  let error = "";
  const live = loadLabLive(); // KAN-197: asked alongside the settings
  try {
    lab = await labSettings();
  } catch (e) {
    error = e instanceof AgentError ? e.message : "The SEO agent did not answer.";
  }
  return (
    <section aria-labelledby="lab-intro" className="space-y-4">
      <p id="lab-intro" className="text-sm text-fg-muted">
        What the lab that fact-checks drafts can run, and the limits it runs with. Nothing is changed here: each value is set in Git, in the file or ConfigMap key shown, and a change goes out with a pull request.
      </p>
      {/* KAN-197 (D-409): the Lab worker, queue, signed evidence and monitoring, live. */}
      <LabLiveView live={await live} />
      {lab ? <LabOverview lab={lab} /> : (
        <Card>
          <p className="text-sm text-fg-muted">The lab&apos;s settings could not be read: {error}</p>
        </Card>
      )}
    </section>
  );
}
