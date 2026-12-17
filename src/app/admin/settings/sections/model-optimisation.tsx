import { runtimeEnv } from "@/lib/runtime-env";
import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import type { ArmConfig, CandidateResult } from "@/lib/model-optimisation/compare";
import { optimisationConfig } from "@/lib/model-optimisation/config";
import { optimisationOverview, type FamilyComparison, type OptimisationOverview, type RolloutView } from "@/lib/model-optimisation/store";
import { ModelOptAction } from "./ModelOptimisationActions";

/**
 * Settings → Integrations → LiteLLM → Model and recipe optimisation (KAN-220, D-425): each task family's pinned
 * baseline and its versions, every recorded candidate compared with it on paired measurements and ranked (or why it
 * is not recommended), the recommendations a person reviews, and the rollouts through the family's configuration
 * owner. Expandable like the other sections (no new page), admins only (the settings page is). Nothing here calls a
 * model or starts an evaluation; unknown is shown as unknown, never as 0.
 */

const API = "/api/admin/model-optimisation";

const STATE_PILL: Record<CandidateResult["state"], { status: string; label: string }> = {
  qualified: { status: "ok", label: "qualified" },
  rejected: { status: "failed", label: "rejected" },
  insufficient_sample: { status: "not available", label: "insufficient sample" },
  needs_evidence: { status: "needs attention", label: "needs evidence" },
  no_benefit: { status: "off", label: "no benefit" },
  stale_baseline: { status: "not available", label: "stale baseline" },
};
const STAGE_PILL: Record<string, string> = { prepared: "pending", applied: "running", promoted: "completed", reversed: "cancelled", stopped: "off" };

const cfgText = (c: ArmConfig) => `${c.model} · prompt ${c.prompt} · ${c.toolchain} · ${c.region ?? "region unknown"} · ${c.resources}`;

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

function CandidateRow({ r, open }: { r: FamilyComparison["ranked"][number]; open: boolean }) {
  const pill = STATE_PILL[r.state];
  return (
    <tr>
      <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>
        {r.rank ? `#${r.rank} ` : ""}
        {r.label}
        <span className="block text-xs text-fg-subtle">{cfgText(r.candidate)}</span>
      </td>
      <td className={td}>
        <StatusPill status={pill.status} label={pill.label} />
        {r.reasons.map((x) => (
          <span key={x} className="block text-xs text-fg-subtle">{x}</span>
        ))}
      </td>
      <td className={td}>
        {r.tradeoffs.map((x) => (
          <span key={x} className="block text-xs">{x}</span>
        ))}
      </td>
      <td className={td}>
        {r.state === "qualified" && !open ? <ModelOptAction url={`${API}/recommendations`} method="POST" label="Propose for review" body={{ measurementId: r.measurementId }} /> : r.state === "qualified" ? "under review" : "—"}
      </td>
    </tr>
  );
}

function FamilyView({ f, openMeasurements }: { f: FamilyComparison; openMeasurements: Set<string> }) {
  return (
    <details className="rounded border border-line p-3">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-fg">{f.family.title} <span className="text-fg-subtle">({f.family.id})</span></span>
        <StatusPill status={f.pinned ? "ok" : "not configured"} label={f.pinned ? `pinned version ${f.pinned.version}` : "no pinned baseline"} />
      </summary>
      <div className="mt-3 space-y-3 text-sm text-fg-muted">
        <p>Owner: {f.family.owner.ref}. {f.family.owner.how} Allowed regions: {f.family.allowedRegions.length ? f.family.allowedRegions.join(", ") : "the pinned baseline's own"}.</p>
        {!f.pinned && <p>Pin the configuration in force now through the admin API (POST {API}/baselines) before candidates can be compared.</p>}
        {f.history.length > 0 && (
          <Table head={<tr><th className={th}>Version</th><th className={th}>Configuration</th><th className={th}>Pinned</th></tr>}>
            {f.history.map((h) => (
              <tr key={h.version}>
                <td className={td}>{h.version}{h.supersededAt ? "" : " (pinned)"}</td>
                <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{cfgText(h.config)}<span className="block text-xs text-fg-subtle">{h.source}: {h.reason}</span></td>
                <td className={td}>{h.pinnedAt.slice(0, 10)} by {h.pinnedBy}{h.supersededAt ? `, superseded ${h.supersededAt.slice(0, 10)}` : ""}</td>
              </tr>
            ))}
          </Table>
        )}
        {f.ranked.length > 0 ? (
          <Table head={<tr><th className={th}>Candidate</th><th className={th}>Verdict</th><th className={th}>Tradeoffs and sample</th><th className={th}>Review</th></tr>}>
            {f.ranked.map((r) => (
              <CandidateRow key={r.measurementId} r={r} open={openMeasurements.has(r.measurementId)} />
            ))}
          </Table>
        ) : (
          f.pinned && <p>No paired measurements recorded for this family. Record them through the admin API (POST {API}/measurements); nothing here runs an evaluation.</p>
        )}
      </div>
    </details>
  );
}

function RolloutItem({ r, trials }: { r: RolloutView; trials: boolean }) {
  const git = r.ownerKind === "git";
  return (
    <details className="rounded border border-line p-3">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-fg [overflow-wrap:anywhere]">{r.family}: version {r.fromVersion} → {r.toConfig.model}</span>
        <StatusPill status={r.revertPending ? "needs attention" : (STAGE_PILL[r.stage] ?? "info")} label={r.revertPending ? "revert pending" : r.stage} />
      </summary>
      <div className="mt-3 space-y-2 text-sm text-fg-muted">
        <p>From: {cfgText(r.fromConfig)}</p>
        <p>To: {cfgText(r.toConfig)}</p>
        <p>Through: {r.ownerRef}{r.changeRef ? ` · applied in ${r.changeRef}` : ""}{r.revertRef ? ` · reverted in ${r.revertRef}` : ""}</p>
        <ul className="list-disc pl-5 text-xs">
          {r.history.map((h) => (
            <li key={`${h.stage}-${h.at}`}>{h.at.slice(0, 16).replace("T", " ")} UTC, {h.stage} by {h.by}: {h.note}</li>
          ))}
        </ul>
        {r.stage === "prepared" && trials && <ModelOptAction url={`${API}/rollouts/${r.id}`} method="PATCH" label="Apply" body={{ action: "apply" }} variant="primary" reference={git ? { key: "changeRef", label: "Pull request that made the change" } : undefined} />}
        {r.stage === "applied" && trials && <ModelOptAction url={`${API}/rollouts/${r.id}`} method="PATCH" label="Promote to pinned" body={{ action: "promote" }} />}
        {(["prepared", "applied", "promoted"].includes(r.stage) || r.revertPending) && (
          <ModelOptAction url={`${API}/rollouts/${r.id}`} method="PATCH" label="Reverse" body={{ action: "reverse" }} variant="danger" reason={{ label: "Why it is reversed", required: true }} reference={git && r.stage !== "prepared" ? { key: "revertRef", label: "Pull request that reverted it" } : undefined} />
        )}
      </div>
    </details>
  );
}

export function ModelOptimisationView({ data }: { data: { data: OptimisationOverview | null; trials: boolean; error: string | null } }) {
  const o = data.data;
  const open = new Set((o?.recommendations ?? []).filter((r) => r.status === "proposed" || r.status === "approved").map((r) => r.measurementId));
  const live = (o?.rollouts ?? []).filter((r) => r.stage === "prepared" || r.stage === "applied" || r.revertPending);
  return (
    <Section id="model-optimisation" title="Model and recipe optimisation" aside={<StatusPill status={data.trials ? "running" : "off"} label={data.trials ? "trials on" : "trials off (pinned in force)"} />}>
      <p className="text-sm text-fg-muted">
        Candidate models, prompts, toolchains, regions and resource sizes compared with each task family&apos;s pinned baseline on paired measurements already recorded (the same equivalent tasks and held-out cases). A candidate that regresses accuracy, critical facts, privacy, reproducibility or evidence coverage, or runs outside the allowed regions, is rejected however cheap; too few samples or an unmeasured gate give no recommendation. Nothing here calls a model or starts an evaluation.
      </p>
      {data.error && <p className="text-sm text-fg-muted">{data.error}</p>}
      {o && (
        <>
          <p className="text-xs text-fg-subtle">Needs {o.minPairs} paired cases, {o.minHeldOut} held out; tolerances from eval-thresholds {o.tolerancesVersion} (Phase 28).</p>
          {o.families.map((f) => (
            <FamilyView key={f.family.id} f={f} openMeasurements={open} />
          ))}
          <h5 className="font-medium text-fg">Recommendations under review</h5>
          {o.recommendations.length ? (
            <Table head={<tr><th className={th}>Candidate</th><th className={th}>Status</th><th className={th}>Review</th></tr>}>
              {o.recommendations.map((r) => (
                <tr key={r.id}>
                  <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{r.family} · {cfgText(r.candidate)}<span className="block text-xs text-fg-subtle">against pinned version {r.baselineVersion}; {r.result.sample.pairs} paired, {r.result.sample.heldOut} held out</span></td>
                  <td className={td}><StatusPill status={r.status === "proposed" ? "review" : r.status} label={r.status} />{r.reviewReason && <span className="block text-xs text-fg-subtle">{r.reviewedBy}: {r.reviewReason}</span>}</td>
                  <td className={td}>
                    {r.status === "proposed" && (
                      <div className="space-y-2">
                        <ModelOptAction url={`${API}/recommendations/${r.id}`} method="PATCH" label="Approve" body={{ decision: "approve" }} variant="primary" reason={{ label: "Review note", required: false }} />
                        <ModelOptAction url={`${API}/recommendations/${r.id}`} method="PATCH" label="Reject" body={{ decision: "reject" }} reason={{ label: "Why it is rejected", required: true }} />
                      </div>
                    )}
                    {r.status === "approved" && data.trials && <ModelOptAction url={`${API}/rollouts`} method="POST" label="Start rollout" body={{ recommendationId: r.id }} />}
                    {r.status === "approved" && !data.trials && "trials off"}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <p className="text-sm text-fg-muted">None yet.</p>
          )}
          <h5 className="font-medium text-fg">Rollouts</h5>
          {o.rollouts.length ? o.rollouts.map((r) => <RolloutItem key={r.id} r={r} trials={data.trials} />) : <p className="text-sm text-fg-muted">None yet.</p>}
          {live.length > 0 && <ModelOptAction url={`${API}/stop`} method="POST" label="Stop trials and restore pinned" variant="danger" reason={{ label: "Why trials are stopped", required: true }} />}
        </>
      )}
    </Section>
  );
}

export async function loadModelOptimisation(): Promise<{ data: OptimisationOverview | null; trials: boolean; error: string | null }> {
  const trials = optimisationConfig(await runtimeEnv()).trials;
  try {
    return { data: await optimisationOverview(), trials, error: null };
  } catch {
    return { data: null, trials, error: "Model optimisation could not be read (is migration 0134 applied?)." };
  }
}
