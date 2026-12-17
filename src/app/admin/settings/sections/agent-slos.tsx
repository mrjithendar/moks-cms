import fs from "node:fs";
import path from "node:path";
import { SectionHeading } from "@/components/admin/SettingsParts";
import { Card, Table, td, th } from "@/components/admin/ui";
import { loadSloSpec, SLO_SPEC_FILE, type SloSpec } from "@/lib/slo/spec";

/**
 * Settings → System & operations → Agent SLOs and alert thresholds (KAN-207 view, D-435). Read-only on purpose: the
 * targets, windows and burn-rate factors are generated into Prometheus rules (npm run slo:rules) that are applied to the
 * cluster by its owner, and the evaluation thresholds gate a model change in CI. A value changed here would not reach
 * either, so the page shows what is committed and where it is changed (docs/slo, D-412 "Rollback").
 */
export const SLO_THRESHOLDS_FILE = "docs/slo/eval-thresholds.json";

type Thresholds = { version: string; metrics: Record<string, { label: string; direction: "higher" | "lower"; unit: string; min_samples: number; floor?: number; max_drop?: number; max_rise?: number; max_ratio?: number }> };

function readThresholds(root: string): Thresholds | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, SLO_THRESHOLDS_FILE), "utf8")) as Thresholds;
  } catch {
    return null;
  }
}

const pct = (n: number) => `${Math.round(n * 1000) / 10} %`;
function target(s: SloSpec["slis"][number]): string {
  const o = s.objective;
  const v = s.kind === "ratio" ? pct(o.target) : o.unit === "usd" ? `$${o.target.toFixed(2)}` : o.unit === "seconds" ? `${o.target} s` : String(o.target);
  return `${o.op} ${v}`;
}
function alertText(s: SloSpec["slis"][number]): string {
  const a = s.alert;
  if (a.type === "burn_rate") return `${a.name}: fast ${a.fast.factor}× (${a.fast.long}/${a.fast.short}, ${a.fast.severity}), slow ${a.slow.factor}× (${a.slow.long}/${a.slow.short}, ${a.slow.severity})`;
  return `${a.name}: over for ${a.for} (${a.severity})`;
}
function gate(m: Thresholds["metrics"][string]): string {
  const parts = [m.floor !== undefined ? `at least ${m.unit === "ratio" ? pct(m.floor) : m.floor}` : null, m.max_drop !== undefined ? `drop at most ${m.unit === "ratio" ? pct(m.max_drop) : m.max_drop}` : null, m.max_rise !== undefined ? `rise at most ${m.max_rise}` : null, m.max_ratio !== undefined ? `at most ${m.max_ratio}× the baseline` : null];
  return parts.filter(Boolean).join(", ") || "—";
}

export default async function AgentSlosSection({ root = process.cwd() }: { root?: string } = {}) {
  let spec: SloSpec | null = null;
  try {
    spec = loadSloSpec(root);
  } catch {
    spec = null;
  }
  const thresholds = readThresholds(root);
  return (
    <>
      <SectionHeading id="agent-slos" title="Agent SLOs and alert thresholds" />
      <p className="mb-3 text-sm text-fg-muted">
        Read-only: these become the cluster&apos;s Prometheus rules and the CI gate for model changes, so they are changed in Git (<code className="text-xs">{SLO_SPEC_FILE}</code> and{" "}
        <code className="text-xs">{SLO_THRESHOLDS_FILE}</code>, then <code className="text-xs">npm run slo:rules</code>). The targets are proposals until the site owner confirms them.
      </p>
      <Card>
        {spec ? (
          <>
            <p className="mb-3 text-xs text-fg-subtle">Spec version {spec.version}</p>
            <Table head={<tr><th className={th}>SLO</th><th className={th}>Target</th><th className={th}>Window</th><th className={th}>Alert</th></tr>}>
              {spec.slis.map((s) => (
                <tr key={s.id}>
                  <td className={td}><span className="text-fg">{s.name}</span><span className="block text-xs text-fg-subtle">{s.id} v{s.version} · at least {s.min_samples} samples</span></td>
                  <td className={`${td} tabular-nums`}>{target(s)}</td>
                  <td className={td}>{s.window}</td>
                  <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{alertText(s)}</td>
                </tr>
              ))}
            </Table>
          </>
        ) : (
          <p className="text-sm text-fg-muted">The SLO spec is not in this build.</p>
        )}
      </Card>
      <Card>
        <h4 className="mb-3 font-semibold text-fg">Evaluation thresholds</h4>
        {thresholds ? (
          <>
            <p className="mb-3 text-xs text-fg-subtle">Version {thresholds.version}. A metric with fewer samples is unknown, and an unknown metric never passes.</p>
            <Table head={<tr><th className={th}>Metric</th><th className={th}>Better</th><th className={th}>Gate</th><th className={th}>Samples</th></tr>}>
              {Object.entries(thresholds.metrics).map(([k, m]) => (
                <tr key={k}>
                  <td className={td}><span className="text-fg">{m.label}</span></td>
                  <td className={td}>{m.direction}</td>
                  <td className={td}>{gate(m)}</td>
                  <td className={`${td} tabular-nums`}>{m.min_samples}</td>
                </tr>
              ))}
            </Table>
          </>
        ) : (
          <p className="text-sm text-fg-muted">The evaluation thresholds are not in this build.</p>
        )}
      </Card>
    </>
  );
}
