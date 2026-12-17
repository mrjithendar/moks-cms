/**
 * Remote Terraform state of Lab experiments (KAN-213, D-418). Every experiment gets its own state object in the
 * sandbox account's state bucket, encrypted at rest, with S3's native lock file next to it, so two runs of one
 * experiment can never write the same state and no experiment can read another's. The bucket is made by the
 * k8s-deployments module lab-sandbox-aws (versioned, encrypted, public access blocked, TLS only); the broker's session
 * policy (broker.ts) allows a session only its own experiment's prefix. Generated source has no backend (D-417): this
 * configuration is passed at `terraform init`.
 */

export const STATE_PREFIX = "experiments";

/** The state bucket of a sandbox account (lab-sandbox-aws names it this way), unless LAB_TF_STATE_BUCKET overrides. */
export const stateBucketName = (accountRef: string, env: Record<string, string | undefined> = process.env) => env.LAB_TF_STATE_BUCKET?.trim() || `moks-lab-tfstate-${accountRef}`;

/** The experiment's own prefix in the bucket: its state object and its lock file both live under it. */
export const statePrefix = (experimentId: string) => `${STATE_PREFIX}/${experimentId}/`;

export type StateBackend = { bucket: string; key: string; region: string; encrypt: true; use_lockfile: true; kms_key_id?: string };

export function stateBackend(x: { accountRef: string; region: string; experimentId: string }, env: Record<string, string | undefined> = process.env): StateBackend {
  if (!/^\d{12}$/.test(x.accountRef)) throw new Error("The state backend needs the sandbox account number.");
  if (!/^[a-z0-9][a-z0-9-]{2,47}$/.test(x.experimentId)) throw new Error("Invalid experiment id for a state key.");
  const kms = env.LAB_TF_STATE_KMS_KEY?.trim();
  return {
    bucket: stateBucketName(x.accountRef, env),
    key: `${statePrefix(x.experimentId)}terraform.tfstate`,
    region: env.LAB_TF_STATE_REGION?.trim() || x.region,
    encrypt: true,
    use_lockfile: true,
    ...(kms ? { kms_key_id: kms } : {}),
  };
}

/** `terraform init` arguments for the backend (`-backend-config=k=v`), in a fixed order. */
export function backendArgs(b: StateBackend): string[] {
  return Object.entries(b)
    .sort(([a], [c]) => a.localeCompare(c))
    .map(([k, v]) => `-backend-config=${k}=${String(v)}`);
}
