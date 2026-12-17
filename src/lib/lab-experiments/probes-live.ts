import { eq } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { sessionPolicy } from "@/lib/lab-cloud/broker";
import { brokerConfig, federationGaps } from "@/lib/lab-cloud/config";
import { tenantUsage } from "@/lib/lab-cloud/spend";
import type { AccountFacts, ProbeDeps } from "./prerequisites";

/**
 * The real, read-only prerequisite views (KAN-211, D-416). Each one reads what this build can read without touching an
 * account; where no read-only reader exists yet it says so ("could not tell"), which becomes a reason with its remedy,
 * never a guess. The budget is read from Phase 31's tables (D-415) without reserving anything; a Service Quotas / IAM
 * reader through the broker plugs in here later.
 */

/** What a Lab session must be allowed to do for each capability the recipes name (Phase 29 session policy). */
export const CAPABILITY_ACTIONS: Record<string, string[]> = {
  "lambda.invoke": ["lambda:InvokeFunction"],
  "logs.read": ["logs:FilterLogEvents"],
};

/** Whether a policy document allows an action, by exact match or a trailing "service:*" wildcard. */
export function policyAllows(policyJson: string, action: string): boolean {
  const doc = JSON.parse(policyJson) as { Statement: { Effect: string; Action: string | string[] }[] };
  const [service] = action.split(":");
  return doc.Statement.some((s) => s.Effect === "Allow" && [s.Action].flat().some((a) => a === action || a === `${service}:*` || a === "*"));
}

/**
 * The tenant's budget for an experiment of `capUsd`, read from lab_cloud_budget and Phase 31's usage (estimates and
 * charges of the day and month). Read-only: nothing is reserved, so a later reservation can still be refused.
 */
export async function budgetFor(exec: Pick<Db, "select" | "execute">, tenant: string, capUsd: number, now: Date) {
  const [b] = await exec.select().from(schema.labCloudBudget).where(eq(schema.labCloudBudget.tenant, tenant));
  if (!b) return { state: "missing" as const, detail: `No Lab cloud budget is set for tenant ${tenant}.` };
  const experimentUsd = Number(b.experimentUsd);
  const dailyUsd = Number(b.dailyUsd);
  const monthlyUsd = Number(b.monthlyUsd);
  const used = await tenantUsage(exec, tenant, now);
  const remainingUsd = Math.max(0, Math.min(experimentUsd, dailyUsd - used.day, monthlyUsd - used.month));
  const detail = `Per experiment $${experimentUsd.toFixed(2)}; today $${used.day.toFixed(2)} of $${dailyUsd.toFixed(2)}; this month $${used.month.toFixed(2)} of $${monthlyUsd.toFixed(2)} spent or reserved.`;
  return remainingUsd >= capUsd ? { state: "ok" as const, remainingUsd, detail } : { state: "insufficient" as const, remainingUsd, detail };
}

export function liveProbeDeps(opts: { env?: Record<string, string | undefined>; now?: () => Date } = {}): ProbeDeps {
  const env = opts.env ?? process.env;
  const now = opts.now ?? (() => new Date());
  return {
    labTarget: async () => {
      try {
        const { labStatus } = await import("@/lib/seo-agent/client");
        const s = await labStatus();
        return { state: s.target.state, detail: s.target.error ?? `${s.target.nodes.length} Lab node(s) reported.` };
      } catch (err) {
        return { state: "unknown", detail: `The Lab status could not be read: ${(err as Error).message}` };
      }
    },
    account: async (id) => {
      const db = await getDb();
      const [a] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, id));
      return a ? ({ id: a.id, accountRef: a.accountRef, status: a.status, connectionStatus: a.connectionStatus, regions: a.regions as string[], scope: a.scope } satisfies AccountFacts) : null;
    },
    capability: async (id, { account, region }) => {
      if (id === "credentials.broker") {
        const c = brokerConfig(env);
        if (!c.enabled) return { ok: false, detail: "The Lab credential broker is off (LAB_CLOUD_CREDENTIALS)." };
        const gaps = federationGaps(c);
        return gaps.length ? { ok: false, detail: `The broker is missing ${gaps.join(", ")}.` } : { ok: true, detail: "The credential broker is on with its workload identity settings." };
      }
      if (id === "egress.aws") return { ok: null, detail: "No read-only check of the Lab Job's egress to AWS exists in this build." };
      const actions = CAPABILITY_ACTIONS[id];
      if (!actions) return { ok: null, detail: `No check is defined for capability ${id}.` };
      const policy = sessionPolicy({ accountRef: account.accountRef, region, experimentId: "probe" });
      const missing = actions.filter((a) => !policyAllows(policy, a));
      return missing.length ? { ok: false, detail: `The Lab session policy does not allow ${missing.join(", ")}.` } : { ok: true, detail: `The Lab session policy allows ${actions.join(", ")} in ${region}.` };
    },
    quota: async () => ({ value: null, detail: "No read-only Service Quotas reader is wired to the broker in this build." }),
    executionRole: async (boundary) => ({ ok: null, detail: `No read-only IAM reader is wired to the broker in this build, so ${boundary} could not be checked.` }),
    budget: async (tenant, capUsd) => {
      try {
        return await budgetFor(await getDb(), tenant, capUsd, now());
      } catch (err) {
        return { state: "unknown", detail: `The Lab cloud budget could not be read: ${(err as Error).message}` };
      }
    },
  };
}
