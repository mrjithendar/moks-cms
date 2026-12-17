"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button, Field, Input, Select } from "@/components/ui/form";

/**
 * Settings → AI & SEO → Lab → Cloud sandbox: client buttons and the add form (KAN-208, KAN-209, KAN-210). Each calls the
 * admin API, which is admin-only and audit-logged; the page is then read again. Nothing here holds or shows a secret.
 */
function useSend() {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  async function send(what: string, path: string, method: "POST" | "PATCH" | "PUT", body: unknown) {
    setBusy(what);
    setError("");
    setNote("");
    try {
      const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; result?: { detail?: string } };
      if (!res.ok) setError([out.error ?? `The request failed (HTTP ${res.status}).`, ...(out.issues ?? []).slice(1)].join(" "));
      else if (out.result?.detail) setNote(out.result.detail);
      router.refresh();
    } catch {
      setError("The request did not reach the site.");
    } finally {
      setBusy("");
    }
  }
  return { busy, error, note, send };
}

export function LabCloudAccountActions({ id, status, supported }: { id: string; status: string; supported: boolean }) {
  const { busy, error, note, send } = useSend();
  const base = `/api/admin/lab/cloud/accounts/${encodeURIComponent(id)}`;
  if (status === "revoked") return <span className="text-xs text-fg-subtle">revoked: no actions</span>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" loading={busy === "test"} onClick={() => send("test", `${base}/test`, "POST", {})}>
          Test connection
        </Button>
        {supported && status !== "enabled" && (
          <Button type="button" variant="secondary" loading={busy === "enable"} onClick={() => send("enable", base, "PATCH", { action: "enable" })}>
            Approve and enable
          </Button>
        )}
        {status === "enabled" && (
          <Button type="button" variant="secondary" loading={busy === "disable"} onClick={() => send("disable", base, "PATCH", { action: "disable" })}>
            Disable
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          loading={busy === "revoke"}
          onClick={() => {
            if (window.confirm("Revoke this account? No new session is issued for it, and it cannot be enabled again.")) void send("revoke", base, "PATCH", { action: "revoke" });
          }}
        >
          Revoke
        </Button>
      </div>
      {note && <Alert tone="info">{note}</Alert>}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

export function LabCloudAccountForm() {
  const { busy, error, send } = useSend();
  const [f, setF] = useState({ name: "", provider: "aws", accountRef: "", regions: "", scope: "", trustRef: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send("add", "/api/admin/lab/cloud/accounts", "POST", {
          name: f.name,
          provider: f.provider,
          accountRef: f.accountRef,
          regions: f.regions.split(/[\s,]+/).filter(Boolean),
          scope: f.scope,
          ...(f.trustRef ? { trustRef: f.trustRef } : {}),
        });
      }}
    >
      <Field label="Account name" htmlFor="lab-cloud-name">
        <Input id="lab-cloud-name" value={f.name} onChange={set("name")} required maxLength={80} />
      </Field>
      <Field label="Provider" htmlFor="lab-cloud-provider" hint="Only AWS can be enabled; Azure and GCP are recorded as unsupported.">
        <Select id="lab-cloud-provider" value={f.provider} onChange={set("provider")}>
          <option value="aws">AWS</option>
          <option value="azure">Azure (unsupported)</option>
          <option value="gcp">GCP (unsupported)</option>
        </Select>
      </Field>
      <Field label="Account id" htmlFor="lab-cloud-ref" hint="The 12-digit AWS account id. Never a key or password.">
        <Input id="lab-cloud-ref" value={f.accountRef} onChange={set("accountRef")} required inputMode="numeric" autoComplete="off" />
      </Field>
      <Field label="Tenant" htmlFor="lab-cloud-scope" hint="Experiments of another tenant are refused.">
        <Input id="lab-cloud-scope" value={f.scope} onChange={set("scope")} required autoComplete="off" />
      </Field>
      <Field label="Allowed regions" htmlFor="lab-cloud-regions" hint="Comma-separated, for example eu-central-1.">
        <Input id="lab-cloud-regions" value={f.regions} onChange={set("regions")} autoComplete="off" />
      </Field>
      <Field label="Trust policy reference" htmlFor="lab-cloud-trust" optional hint="The IAM role ARN the broker assumes with the cluster's workload identity.">
        <Input id="lab-cloud-trust" value={f.trustRef} onChange={set("trustRef")} autoComplete="off" />
      </Field>
      <div className="sm:col-span-2 space-y-2">
        <Button type="submit" loading={busy === "add"}>
          Record account
        </Button>
        {error && <Alert>{error}</Alert>}
      </div>
    </form>
  );
}

export function LabCloudApprovalActions({ id, status }: { id: string; status: string }) {
  const { busy, error, send } = useSend();
  const base = `/api/admin/lab/cloud/approvals/${encodeURIComponent(id)}`;
  if (status !== "pending" && status !== "approved") return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {status === "pending" && (
          <Button type="button" variant="secondary" loading={busy === "approve"} onClick={() => send("approve", base, "PATCH", { action: "approve", ttlMinutes: 60 })}>
            Approve for 1 hour
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          loading={busy === "invalidate"}
          onClick={() => {
            const reason = window.prompt("Why is this plan withdrawn?");
            if (reason && reason.trim().length >= 3) void send("invalidate", base, "PATCH", { action: "invalidate", reason: reason.trim() });
          }}
        >
          Invalidate
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

/** KAN-210 (D-415): the provisioning kill switch. Turning it off never stops cleanup. */
export function LabCloudKillSwitch({ enabled }: { enabled: boolean }) {
  const { busy, error, send } = useSend();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {enabled ? (
          <Button
            type="button"
            variant="secondary"
            loading={busy === "off"}
            onClick={() => {
              const reason = window.prompt("Why turn provisioning off? (cleanup keeps running)");
              if (reason) void send("off", "/api/admin/lab/cloud/control", "PUT", { enabled: false, reason });
            }}
          >
            Turn provisioning off
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            loading={busy === "on"}
            onClick={() => {
              const reason = window.prompt("Why turn provisioning on? Approved plans within budget can then be applied to sandbox accounts.");
              if (reason) void send("on", "/api/admin/lab/cloud/control", "PUT", { enabled: true, reason });
            }}
          >
            Turn provisioning on
          </Button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

export function LabCloudBudgetForm({ tenant = "" }: { tenant?: string }) {
  const { busy, error, send } = useSend();
  const [f, setF] = useState({ tenant, experimentUsd: "", dailyUsd: "", monthlyUsd: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send("budget", "/api/admin/lab/cloud/budgets", "PUT", { tenant: f.tenant, experimentUsd: Number(f.experimentUsd), dailyUsd: Number(f.dailyUsd), monthlyUsd: Number(f.monthlyUsd) });
      }}
    >
      <Field label="Tenant" htmlFor="lab-budget-tenant">
        <Input id="lab-budget-tenant" value={f.tenant} onChange={set("tenant")} required autoComplete="off" />
      </Field>
      <Field label="Per experiment (USD)" htmlFor="lab-budget-exp">
        <Input id="lab-budget-exp" value={f.experimentUsd} onChange={set("experimentUsd")} required inputMode="decimal" />
      </Field>
      <Field label="Per day (USD)" htmlFor="lab-budget-day">
        <Input id="lab-budget-day" value={f.dailyUsd} onChange={set("dailyUsd")} required inputMode="decimal" />
      </Field>
      <Field label="Per month (USD)" htmlFor="lab-budget-month">
        <Input id="lab-budget-month" value={f.monthlyUsd} onChange={set("monthlyUsd")} required inputMode="decimal" />
      </Field>
      <div className="sm:col-span-2 space-y-2">
        <Button type="submit" loading={busy === "budget"}>
          Save budget
        </Button>
        {error && <Alert>{error}</Alert>}
      </div>
    </form>
  );
}

export function LabCloudReviewAction({ id }: { id: string }) {
  const { busy, error, send } = useSend();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          loading={busy === "review"}
          onClick={() => {
            const v = window.prompt("Estimated cost of this experiment in USD:");
            if (v && Number.isFinite(Number(v))) void send("review", `/api/admin/lab/cloud/reservations/${encodeURIComponent(id)}`, "PATCH", { estimateUsd: Number(v) });
          }}
        >
          Set estimate
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

export function LabCloudLiftQuarantine({ id }: { id: string }) {
  const { busy, error, send } = useSend();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          loading={busy === "lift"}
          onClick={() => {
            const reason = window.prompt("What was fixed? (lifting the quarantine allows new sessions and applies again)");
            if (reason) void send("lift", `/api/admin/lab/cloud/accounts/${encodeURIComponent(id)}/quarantine`, "POST", { action: "lift", reason });
          }}
        >
          Lift quarantine
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
