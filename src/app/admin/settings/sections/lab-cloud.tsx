import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { listAccounts, type AccountView } from "@/lib/lab-cloud/accounts";
import { listApprovals, type ApprovalView } from "@/lib/lab-cloud/approvals";
import { ACTIVE_POLICY } from "@/lib/lab-cloud/infra-policy";
import { brokerConfig, federationGaps } from "@/lib/lab-cloud/config";
import { SANDBOX_REGISTRY } from "@/lib/lab-cloud/model";
import { LabCloudAccountActions, LabCloudAccountForm, LabCloudApprovalActions } from "./LabCloudActions";

/**
 * Settings → AI & SEO → Lab → Cloud sandbox (KAN-208, D-413): the cloud sandbox accounts, expandable like the other
 * Lab sections (no new page or tab), admins only (the settings page is). Records hold no secret; nothing here shows a
 * credential, a token or a key, and the broker's settings are shown by name only.
 */

const CONNECTION_PILL: Record<string, { status: string; label: string }> = {
  ok: { status: "ok", label: "identity verified" },
  unknown: { status: "unknown", label: "not tested" },
  trust_missing: { status: "down", label: "trust missing" },
  identity_mismatch: { status: "down", label: "identity mismatch" },
  production_account: { status: "down", label: "production account" },
  unsupported: { status: "off", label: "unsupported" },
  error: { status: "down", label: "error" },
};
const STATUS_PILL: Record<string, string> = { enabled: "ok", pending: "pending", disabled: "off", revoked: "down" };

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

const when = (iso: string | null) => (iso ? `${iso.replace("T", " ").slice(0, 16)} UTC` : "—");

export type LabCloudData = {
  accounts: AccountView[];
  broker: { enabled: boolean; missing: string[]; audience: string; sessionSeconds: number };
  registry: { version: number; sandbox: number; production: number };
  error: string | null;
  approvals: ApprovalView[];
  policyVersion: string;
  approvalsError: string | null;
};

export function LabCloudAccounts({ data }: { data: LabCloudData }) {
  const { accounts, broker, registry } = data;
  const trouble = accounts.filter((a) => a.status !== "revoked" && ["trust_missing", "identity_mismatch", "production_account", "error"].includes(a.connectionStatus));
  return (
    <Section
      id="lab-cloud-accounts"
      title={`Cloud sandbox accounts (${accounts.length})`}
      aside={<StatusPill status={broker.enabled ? (trouble.length ? "down" : "ok") : "off"} label={broker.enabled ? (trouble.length ? `${trouble.length} need attention` : "credentials on") : "credentials off"} />}
    >
      <p className="text-sm text-fg-muted">
        Lab experiments that need a real cloud get short-lived credentials (at most an hour, one experiment each) from the CMS&apos;s credential broker, never a stored key. The broker presents the cluster&apos;s workload identity to AWS STS for an account&apos;s role, only for an enabled sandbox account listed in the sandbox registry in Git (version {registry.version}: {registry.sandbox} sandbox, {registry.production} production), and checks the account STS reports. Lab pods never hold the token or the credentials. Azure and GCP are recorded as unsupported.
      </p>
      <p className="text-xs text-fg-subtle">
        Broker: {broker.enabled ? "on" : "off (LAB_CLOUD_CREDENTIALS is not on: no session is issued and nothing is called)"}; audience {broker.audience}; sessions of {broker.sessionSeconds} s.
        {broker.missing.length > 0 && <> Not set: {broker.missing.join(", ")} (accounts report trust missing until they are).</>}
      </p>
      {data.error && <p className="text-sm text-fg-muted">{data.error}</p>}
      {accounts.length > 0 && (
        <Table head={<tr><th className={th}>Account</th><th className={th}>Scope</th><th className={th}>State</th><th className={th}>Connection</th><th className={th}>Actions</th></tr>}>
          {accounts.map((a) => (
            <tr key={a.id}>
              <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>
                <span className="text-fg">{a.name}</span>
                <span className="block text-xs text-fg-subtle">{a.provider.toUpperCase()} {a.accountRef}{a.inRegistry ? " · in the sandbox registry" : ""}</span>
                {a.trustRef && <span className="block text-xs text-fg-subtle">role {a.trustRef}</span>}
              </td>
              <td className={td}>
                tenant {a.scope}
                <span className="block text-xs text-fg-subtle">{a.regions.join(", ") || "no region"}</span>
              </td>
              <td className={td}>
                <StatusPill status={!a.supported ? "off" : STATUS_PILL[a.status] ?? "unknown"} label={!a.supported ? "unsupported" : a.status} />
                <span className="block text-xs text-fg-subtle">{a.approvedBy ? `approved by ${a.approvedBy}, ${when(a.approvedAt)}` : a.registryNote ?? "not approved"}</span>
              </td>
              <td className={td}>
                <StatusPill status={CONNECTION_PILL[a.connectionStatus]?.status ?? "unknown"} label={CONNECTION_PILL[a.connectionStatus]?.label ?? a.connectionStatus} />
                <span className="block text-xs text-fg-subtle">{a.lastCheckedAt ? `checked ${when(a.lastCheckedAt)}` : "never checked"}</span>
                {a.connectionStatus === "trust_missing" && (
                  <span className="block text-xs text-fg-subtle">Add the cluster&apos;s OIDC issuer as an identity provider in the account and let the role trust the broker&apos;s service account (runbook in D-413).</span>
                )}
              </td>
              <td className={td}>
                <LabCloudAccountActions id={a.id} status={a.status} supported={a.supported} />
              </td>
            </tr>
          ))}
        </Table>
      )}
      {!data.error && (
        <details>
          <summary className="cursor-pointer text-sm text-fg">Record a sandbox account</summary>
          <div className="mt-3">
            <LabCloudAccountForm />
          </div>
        </details>
      )}
    </Section>
  );
}

const APPROVAL_PILL: Record<string, string> = { pending: "pending", approved: "ok", applied: "completed", denied: "failed", invalidated: "off", expired: "off" };
const short = (d: string) => d.slice(0, 12);

type DiffRow = { address: string; actions: string[]; changes: { path: string; before: unknown; after: unknown }[] };
const shown = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v));

/**
 * Infrastructure plan approvals (KAN-209, D-414): each plan's account, region, experiment, digests, policy version,
 * decision with every denial reason, and its sanitised diff (sensitive values masked); Approve and Invalidate.
 */
export function LabCloudApprovals({ data }: { data: LabCloudData }) {
  const open = data.approvals.filter((a) => a.effectiveStatus === "pending").length;
  return (
    <Section id="lab-cloud-approvals" title={`Infrastructure plan approvals (${data.approvals.length})`} aside={<StatusPill status={open ? "pending" : "ok"} label={open ? `${open} waiting` : "none waiting"} />}>
      <p className="text-sm text-fg-muted">
        A Lab experiment reaches a sandbox account only with an approved, bounded Terraform plan. Each plan is checked against the policy bundle in Git ({data.policyVersion}): AWS only, allowed regions and resource types (a minimal Lambda set), capacity limits, ownership and expiry tags, no provisioners, no unapproved public endpoint and no privilege change. Its author cannot approve it; an approval binds the account, region, experiment, source and plan digests, policy version and limits, and expires. Everything is checked again immediately before apply, and anything that changed blocks it.
      </p>
      {data.approvalsError && <p className="text-sm text-fg-muted">{data.approvalsError}</p>}
      {data.approvals.length > 0 && (
        <Table head={<tr><th className={th}>Experiment</th><th className={th}>Plan</th><th className={th}>Decision</th><th className={th}>Approval</th><th className={th}>Actions</th></tr>}>
          {data.approvals.map((a) => {
            const reasons = (a.decision.reasons as { code: string; message: string }[] | undefined) ?? [];
            return (
              <tr key={a.id}>
                <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>
                  <span className="text-fg">{a.experimentId}</span>
                  <span className="block text-xs text-fg-subtle">{a.accountRef ?? a.accountId} · {a.region}</span>
                  <span className="block text-xs text-fg-subtle">by {a.authoredBy}</span>
                </td>
                <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>
                  <span className="block text-xs">plan {short(a.planDigest)} · source {short(a.sourceDigest)}</span>
                  <span className="block text-xs text-fg-subtle">{a.policyVersion}{a.policyCurrent ? "" : " (not the active policy)"}</span>
                  {(a.diff as DiffRow[]).length > 0 && (
                    <details>
                      <summary className="cursor-pointer text-xs text-fg">Sanitised diff ({a.diff.length})</summary>
                      <ul className="mt-1 space-y-1 text-xs">
                        {(a.diff as DiffRow[]).map((d) => (
                          <li key={d.address}>
                            <span className="text-fg">{d.actions.join("/")} {d.address}</span>
                            {d.changes.slice(0, 12).map((c) => (
                              <span key={c.path} className="block text-fg-subtle [overflow-wrap:anywhere]">{c.path}: {shown(c.before)} → {shown(c.after)}</span>
                            ))}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </td>
                <td className={td}>
                  <StatusPill status={reasons.length ? "failed" : "ok"} label={reasons.length ? "denied" : "allowed"} />
                  {reasons.slice(0, 6).map((r, i) => (
                    <span key={`${r.code}-${i}`} className="block text-xs text-fg-subtle">{r.message}</span>
                  ))}
                </td>
                <td className={td}>
                  <StatusPill status={APPROVAL_PILL[a.effectiveStatus] ?? "unknown"} label={a.effectiveStatus} />
                  <span className="block text-xs text-fg-subtle">
                    {a.approvedBy ? `by ${a.approvedBy}, until ${when(a.expiresAt)}` : a.invalidatedReason ? `invalidated: ${a.invalidatedReason}` : "not approved"}
                  </span>
                </td>
                <td className={td}>
                  <LabCloudApprovalActions id={a.id} status={a.effectiveStatus} />
                </td>
              </tr>
            );
          })}
        </Table>
      )}
    </Section>
  );
}

export async function loadLabCloud(): Promise<LabCloudData> {
  const c = brokerConfig();
  const base = {
    broker: { enabled: c.enabled, missing: federationGaps(c), audience: c.audience, sessionSeconds: c.sessionSeconds },
    registry: { version: SANDBOX_REGISTRY.version, sandbox: SANDBOX_REGISTRY.sandbox.length, production: SANDBOX_REGISTRY.production.length },
  };
  const [accounts, approvals] = await Promise.allSettled([listAccounts(), listApprovals()]);
  return {
    ...base,
    accounts: accounts.status === "fulfilled" ? accounts.value : [],
    error: accounts.status === "fulfilled" ? null : "The cloud accounts could not be read (is migration 0124 applied?).",
    approvals: approvals.status === "fulfilled" ? approvals.value : [],
    policyVersion: ACTIVE_POLICY.version,
    approvalsError: approvals.status === "fulfilled" ? null : "The plan approvals could not be read (is migration 0125 applied?).",
  };
}

/** Every Lab cloud section, in the order they show on the Lab page. */
export function LabCloudView({ data }: { data: LabCloudData }) {
  return (
    <div className="space-y-4" data-testid="lab-cloud">
      <LabCloudAccounts data={data} />
      <LabCloudApprovals data={data} />
    </div>
  );
}
