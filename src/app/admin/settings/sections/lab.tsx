import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { LAB_NODE_NAME, LAB_NODE_SELECTOR } from "@/lib/lab-targets/model";
import { discover, listTargets, type TargetView } from "@/lib/lab-targets/store";
import { AgentError, labSettings, type LabSettingRow, type LabSettings, type LabTargetsDiscovery } from "@/lib/seo-agent/client";
import { LabTargetActions } from "./LabTargetActions";
import { loadLabLive } from "@/lib/lab/status";
import { LabLiveView } from "./lab-status";
import { LabCloudView, loadLabCloud } from "./lab-cloud";
import { LabCostView, loadLabCost } from "./lab-cost";
import { LabLearningView, loadLabLearning } from "./lab-learning";
import { LabBrandView, loadLabBrand } from "./lab-brand";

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
          The Lab pods are retired (2026-12-18, D-444): the agent has no Lab Job templates, so drafts are not run in the lab. The Ubuntu desktop on worker-4 is the Lab. The lists below are what the agent would use.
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

const HEALTH_PILL: Record<string, string> = { ready: "ok", unknown: "unknown", unsupported: "off", absent: "down", not_ready: "down", cordoned: "warning", misconfigured: "down" };

/**
 * Execution targets (KAN-192, KAN-203, D-406): the targets in the CMS and what the Lab Manager discovers of worker-4
 * from the Kubernetes API. Exported for the render test. Credential references are never shown (only whether one is set).
 */
export function LabTargets({ targets, discovery, discoveryError }: { targets: TargetView[]; discovery: LabTargetsDiscovery | null; discoveryError: string | null }) {
  const worker = discovery?.worker;
  return (
    <Part
      id="lab-targets"
      title={`Execution targets (${targets.length})`}
      aside={<StatusPill status={worker ? (worker.available ? "ok" : "down") : "unknown"} label={worker ? (worker.available ? `${LAB_NODE_NAME} can take Lab Jobs` : "Lab runs queue") : "not discovered"} />}
    >
      <p className="mb-3 text-sm text-fg-muted">
        Lab Jobs run only on {LAB_NODE_NAME}, an ordinary K3s worker that also runs normal workloads: every Lab pod gets the node selector{" "}
        <Code>{Object.entries(LAB_NODE_SELECTOR).map(([k, v]) => `${k}=${v}`).join(", ")}</Code> and no toleration, set in the Lab Manager&apos;s code, and the Lab Manager checks the node&apos;s own name. When {LAB_NODE_NAME} is absent, NotReady, cordoned, tainted, full, disabled or in maintenance, runs wait in the queue and an alert fires; they never run on worker-1, worker-2 or worker-3.
      </p>
      <Table head={<tr><th className={th}>Target</th><th className={th}>Kind</th><th className={th}>State</th><th className={th}>Health</th><th className={th}>Capabilities</th><th className={th}>Actions</th></tr>}>
        {targets.map((t) => (
          <tr key={t.id}>
            <td className={td}>
              <span className="text-fg">{t.name}</span>
              <span className="block text-xs text-fg-subtle">
                {t.id}
                {t.hasCredentialRef ? " · credential reference set" : ""}
                {t.reconciledFromRunner ? " · reconciled from the retired runner record" : ""}
              </span>
            </td>
            <td className={td}>
              {t.os}, {t.connection}
              {t.hostname && <span className="block text-xs text-fg-subtle">{t.hostname}</span>}
              <span className="block text-xs text-fg-subtle">at most {t.concurrency} at once, {t.timeoutSeconds} s each</span>
            </td>
            <td className={td}>
              <StatusPill status={!t.supported ? "off" : t.maintenance ? "warning" : t.enabled ? "ok" : "off"} label={!t.supported ? "unsupported" : t.maintenance ? "maintenance" : t.enabled ? "enabled" : "disabled"} />
            </td>
            <td className={td}>
              <StatusPill status={HEALTH_PILL[t.health] ?? "unknown"} label={t.health.replace("_", " ")} />
              <span className="block text-xs text-fg-subtle">{t.healthCheckedAt ? `probed ${t.healthCheckedAt.replace("T", " ").slice(0, 16)} UTC` : "not probed yet"}</span>
            </td>
            <td className={td}>
              {t.capabilities.length ? (
                <ul className="space-y-0.5">
                  {t.capabilities.map((c) => (
                    <li key={c.id} className="text-xs">
                      <span className={c.ok ? "text-fg" : "text-fg-subtle"}>{c.ok ? "✓" : "✗"} {c.id}</span>
                      {c.detail && <span className="text-fg-subtle">: {c.detail}</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                "—"
              )}
            </td>
            <td className={td}>
              <LabTargetActions id={t.id} enabled={t.enabled} maintenance={t.maintenance} supported={t.supported} />
            </td>
          </tr>
        ))}
      </Table>
      <p className="mt-3 text-xs text-fg-subtle">
        {discovery
          ? worker
            ? `Discovered now from the Kubernetes API: ${worker.nodes.length ? worker.nodes.map((n) => `${n.name} (${n.schedulable ? "Ready" : n.reason ?? "not schedulable"})`).join(", ") : "no node carries the Lab labels"}${worker.known ? "" : " (the nodes could not be read)"}. Queue: ${discovery.queue ? `${discovery.queue.active} running, ${discovery.queue.waiting} waiting, up to ${discovery.queue.wait_s} s${discovery.queue.paused ? ", dispatch paused" : ""}` : "none"}.`
            : "The agent has no Lab Manager: the Lab pods are retired (D-444)."
          : `Discovery did not answer: ${discoveryError ?? "no answer"}.`}
      </p>
    </Part>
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
  const cloud = loadLabCloud(); // KAN-208..210: cloud sandbox accounts, approvals and spend
  const learning = loadLabLearning(); // KAN-218: execution history, recurring problems and recipe proposals
  const cost = loadLabCost(); // KAN-219: cost ledger, forecasts and the pre-approval panel
  const brand = loadLabBrand(); // KAN-197 (D-431): MOKS-Labs watermark settings, live preview, versions
  try {
    lab = await labSettings();
  } catch (e) {
    error = e instanceof AgentError ? e.message : "The SEO agent did not answer.";
  }
  let targets: TargetView[] = [];
  let targetsError = "";
  try {
    targets = await listTargets();
  } catch {
    targetsError = "The Lab targets could not be read (is migration 0119 applied?).";
  }
  const found = targets.length ? await discover() : { discovery: null, error: null };
  return (
    <section aria-labelledby="lab-intro" className="space-y-4">
      <p id="lab-intro" className="text-sm text-fg-muted">
        What the lab that fact-checks drafts can run, and the limits it runs with. Execution targets can be probed, enabled, disabled or put in maintenance here, cloud sandbox accounts recorded, tested, approved or revoked, recipe proposals drafted from the execution history and reviewed, cost forecasts recorded before approval, and the MOKS-Labs watermark set and previewed (admins only, audit-logged); every other value is set in Git, in the file or ConfigMap key shown, and a change goes out with a pull request.
      </p>
      {targets.length > 0 && <LabTargets targets={targets} discovery={found.discovery} discoveryError={found.error} />}
      {targetsError && (
        <Card>
          <p className="text-sm text-fg-muted">{targetsError}</p>
        </Card>
      )}
      {/* KAN-197 (D-409): the Lab worker, queue, signed evidence and monitoring, live. */}
      <LabLiveView live={await live} />
      {/* KAN-208..210 (D-413..D-415): cloud sandbox accounts, plan approvals, spend and cleanup. */}
      <LabCloudView data={await cloud} />
      {/* KAN-218 (D-423): what the execution history shows, and recipe proposals drafted from it (never applied). */}
      <LabLearningView data={await learning} />
      {/* KAN-219 (D-424): what verifications cost and what an experiment is forecast to cost before approval. */}
      <LabCostView data={await cost} />
      {/* KAN-197 (D-430, D-431): the MOKS-Labs watermark on published Lab evidence, with live previews and rollback. */}
      <LabBrandView data={await brand} />
      {lab ? <LabOverview lab={lab} /> : (
        <Card>
          <p className="text-sm text-fg-muted">The lab&apos;s settings could not be read: {error}</p>
        </Card>
      )}
    </section>
  );
}
