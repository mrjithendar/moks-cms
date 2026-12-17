/**
 * Lab ownership of a cloud resource, from its tags alone (KAN-209, KAN-210; D-414, D-415). Cleanup uses only this,
 * never the policy engine, an approval or the provisioning switch, so it keeps working when any of those is down or
 * off. The tag names are the policy bundle's (tests/lab-cloud-plans.test.ts checks they agree).
 *
 * verified: all three tags present and well-formed (owner moks-lab, an experiment id, an ISO expiry).
 * partial:  the owner tag or another Lab tag is present but something is missing or malformed: never deleted,
 *           quarantined and alerted.
 * foreign:  no Lab tag at all: not the Lab's; never touched.
 */
export const OWNER_TAG = { key: "moks:owner", value: "moks-lab" } as const;
export const EXPERIMENT_TAG = "moks:experiment";
export const EXPIRES_TAG = "moks:expires-at";
const EXPERIMENT = /^[a-z0-9][a-z0-9-]{2,47}$/;

export type Ownership = { verdict: "verified" | "partial" | "foreign"; experimentId: string | null; expiresAt: Date | null; missing: string[] };

export function labOwnership(tags: Record<string, unknown> | null | undefined): Ownership {
  const t = tags ?? {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(t, k);
  if (!has(OWNER_TAG.key) && !has(EXPERIMENT_TAG) && !has(EXPIRES_TAG)) return { verdict: "foreign", experimentId: null, expiresAt: null, missing: [] };
  const missing: string[] = [];
  if (t[OWNER_TAG.key] !== OWNER_TAG.value) missing.push(OWNER_TAG.key);
  const exp = typeof t[EXPERIMENT_TAG] === "string" && EXPERIMENT.test(t[EXPERIMENT_TAG] as string) ? (t[EXPERIMENT_TAG] as string) : null;
  if (!exp) missing.push(EXPERIMENT_TAG);
  const at = typeof t[EXPIRES_TAG] === "string" ? new Date(t[EXPIRES_TAG] as string) : null;
  const expiresAt = at && !Number.isNaN(at.getTime()) ? at : null;
  if (!expiresAt) missing.push(EXPIRES_TAG);
  return { verdict: missing.length ? "partial" : "verified", experimentId: exp, expiresAt, missing };
}

/** Whether cleanup may delete it now on ownership grounds: verified Lab-owned and expired. */
export const cleanupDue = (o: Ownership, now: Date) => o.verdict === "verified" && o.expiresAt !== null && o.expiresAt.getTime() <= now.getTime();
