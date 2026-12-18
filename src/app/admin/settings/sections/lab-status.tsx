import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { LAB_ALERTS, type LabLive } from "@/lib/lab/status";

const TARGET_PILL: Record<string, { status: string; label: string }> = {
  ready: { status: "ok", label: "ready" },
  unavailable: { status: "down", label: "unavailable" },
  not_joined: { status: "needs attention", label: "not joined" },
  unknown: { status: "not available", label: "unknown" },
  off: { status: "not available", label: "off" },
};
const JOB_PILL: Record<string, string> = { waiting: "pending", running: "running", succeeded: "completed", failed: "failed" };

function Section({ id, title, aside, open, children }: { id: string; title: string; aside?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <Card>
      <details open={open} className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
          <h4 id={id} className="font-semibold text-fg">{title}</h4>
          {aside}
        </summary>
        <div className="mt-3 space-y-3">{children}</div>
      </details>
    </Card>
  );
}

const when = (iso: string | null | undefined) => (iso ? iso.replace("T", " ").replace(/(:\d\d)(\.\d+)?(Z|\+00:00)$/, "$1 UTC") : "—");

/**
 * The Lab's live state, drawn read-only (KAN-197, D-409): the worker and target, the queue, signed evidence, and the
 * alerts that watch them. One page, expandable sections, no tabs; tables become cards on a phone. Exported for the
 * render test with a fixed answer.
 */
export function LabLiveView({ live }: { live: LabLive }) {
  const { status, evidence } = live;
  const target = status?.target;
  // No Lab Manager in the agent: the Lab pods are retired (D-444), so a target the agent cannot read is off, not a fault.
  const retired = status?.configured === false;
  const pill = retired ? TARGET_PILL.off! : TARGET_PILL[target?.state ?? "unknown"] ?? TARGET_PILL.unknown!;
  return (
    <div className="space-y-4" data-testid="lab-live">
      <Section id="lab-worker" title={`Worker and target${target ? `: ${target.name}` : ""}`} open aside={<StatusPill status={pill.status} label={pill.label} />}>
        {!status ? (
          <p className="text-sm text-fg-muted">{live.statusError ?? "No answer."}</p>
        ) : (
          <>
            {retired ? (
              <p className="rounded-lg border border-line bg-surface p-3 text-sm text-fg-muted">
                No Lab pods run in the cluster: they were retired on 2026-12-18 (D-444) and the agent creates no Lab Jobs. The Ubuntu desktop on worker-4 is the Lab.
              </p>
            ) : target!.state !== "ready" && (
              <p className="rounded-lg border border-warning-line bg-warning-soft p-3 text-sm text-warning-strong">
                {target!.state === "not_joined"
                  ? "No node carries the Lab label yet. Lab Jobs wait until the Lab worker joins; they never run on another worker."
                  : target!.state === "unknown"
                    ? `The Lab worker's state could not be read${target!.error ? ` (${target!.error})` : ""}. Nothing is assumed.`
                    : "The Lab worker is not ready. Lab Jobs wait and are not moved to another worker."}
              </p>
            )}
            {target!.nodes.length > 0 && (
              <Table head={<tr><th className={th}>Node</th><th className={th}>State</th><th className={th}>Lab placement</th><th className={th}>Capacity</th></tr>}>
                {target!.nodes.map((n) => (
                  <tr key={n.name}>
                    <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>
                      <span className="text-fg">{n.name}</span>
                      <span className="block text-xs text-fg-subtle">{[n.kubelet, n.gui ? "desktop runs" : ""].filter(Boolean).join(" · ") || "—"}</span>
                    </td>
                    <td className={td}>
                      <StatusPill status={n.ready && n.schedulable ? "ok" : "down"} label={n.ready ? (n.schedulable ? "ready" : "cordoned") : "not ready"} />
                      <span className="block text-xs text-fg-subtle">since {when(n.ready_since)}{n.pressure.length ? `; pressure: ${n.pressure.join(", ")}` : ""}</span>
                    </td>
                    <td className={td}>{!n.lab_node ? "not worker-4 with the GUI label" : n.blocking_taints.length ? `blocked by taint: ${n.blocking_taints.join(", ")}` : "worker-4, GUI label set"}</td>
                    <td className={`${td} tabular-nums`}>{[n.allocatable.cpu && `${n.allocatable.cpu} CPU`, n.allocatable.memory].filter(Boolean).join(" / ") || "—"}</td>
                  </tr>
                ))}
              </Table>
            )}
            <p className="text-xs text-fg-subtle">Checked {when(status.checked_at)}. Addresses, credentials and desktop passwords are never shown here.</p>
            {live.desktop ? (
              <p className="text-sm">
                <a className="text-accent underline" href={live.desktop} rel="noopener noreferrer" target="_blank">Open the Lab desktop</a>
                <span className="block text-xs text-fg-subtle">Through the access gateway, which asks you to sign in. No password or key is stored on this site.</span>
              </p>
            ) : (
              <p className="text-xs text-fg-subtle">No desktop access link is set (LAB_DESKTOP_URL).</p>
            )}
          </>
        )}
      </Section>

      <Section id="lab-queue" title="Queue" aside={status ? <span className="text-sm tabular-nums text-fg-muted">{status.queue.in_flight} in flight, {status.queue.waiting} waiting</span> : undefined}>
        {!status ? (
          <p className="text-sm text-fg-muted">{live.statusError ?? "No answer."}</p>
        ) : (
          <>
            {status.queue.error && <p className="text-sm text-danger">{status.queue.error}</p>}
            {status.queue.jobs.length ? (
              <Table head={<tr><th className={th}>Lab Job</th><th className={th}>State</th><th className={th}>Created</th></tr>}>
                {status.queue.jobs.map((j) => (
                  <tr key={j.name}>
                    <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}><span className="text-fg">{j.name}</span></td>
                    <td className={td}>
                      <StatusPill status={JOB_PILL[j.state] ?? "info"} label={j.state} />
                      {j.waiting_reason && <span className="block text-xs text-fg-subtle">{j.waiting_reason}</span>}
                    </td>
                    <td className={`${td} tabular-nums`}>{when(j.created_at)}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p className="text-sm text-fg-muted">No Lab Jobs now.</p>
            )}
            <p className="text-xs text-fg-subtle">
              Waiting on shared services: {Object.entries(status.queue.demand).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}. Finished Jobs are removed by the Lab after each run.
            </p>
          </>
        )}
      </Section>

      <Section id="lab-evidence" title="Signed evidence" aside={evidence ? <span className="text-sm tabular-nums text-fg-muted">{evidence.week.accepted} countersigned, {evidence.week.rejected} refused this week</span> : undefined}>
        {!evidence ? (
          <p className="text-sm text-fg-muted">{live.evidenceError ?? "No answer."}</p>
        ) : (
          <>
            {evidence.reasons.length > 0 && (
              <p className="text-sm text-fg-muted">Refused because: {evidence.reasons.map((r) => `${r.reason} (${r.n})`).join("; ")}.</p>
            )}
            {evidence.recent.length ? (
              <Table head={<tr><th className={th}>Run</th><th className={th}>State</th><th className={th}>Kind</th><th className={th}>Expires</th></tr>}>
                {evidence.recent.map((r) => (
                  <tr key={r.id}>
                    <td className={`${td} tabular-nums`}>{when(r.signedAt ?? r.createdAt)}<span className="block text-xs text-fg-subtle">{r.mode} on {r.target}</span></td>
                    <td className={td}>
                      <StatusPill status={r.status === "accepted" ? "verified" : "failed"} label={r.status === "accepted" ? "countersigned" : "refused"} />
                      {r.reason && <span className="block text-xs text-fg-subtle">{r.reason}</span>}
                    </td>
                    <td className={td}>{r.kind === "emulation" ? "emulated services (not the real cloud)" : r.kind}</td>
                    <td className={`${td} tabular-nums`}>{when(r.expiresAt)}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p className="text-sm text-fg-muted">No signed evidence yet.</p>
            )}
            <p className="text-xs text-fg-subtle">A reader&apos;s page shows a signed result only for countersigned evidence that still matches its record and has not expired.</p>
          </>
        )}
      </Section>

      <Section id="lab-alerts" title="Monitoring">
        <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
          {LAB_ALERTS.map((a) => (
            <li key={a.name}>
              <code className="text-xs">{a.name}</code>: {a.when}
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-subtle">The alerts are Prometheus rules sent to Alertmanager; Grafana and Loki show the metrics and the Lab Jobs&apos; logs.</p>
      </Section>
    </div>
  );
}
