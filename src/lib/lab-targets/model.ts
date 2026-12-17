import { z } from "zod";

/**
 * Lab execution targets (KAN-192, KAN-203, D-406, D-440): what a target is, and what may be stored.
 *
 * One target runs Lab Jobs: `linux-lab`, the target id kept for history, which is the K3s worker worker-4 (D-440). It is
 * an ordinary worker that also runs normal workloads; its placement policy (worker-4's hostname and the GUI capability
 * label, no taint and no toleration) is fixed in the Lab Manager's code (seo-agent/app/execution/lab_placement.py); the CMS only shows it and
 * refuses any other selector, so no record can widen where Lab pods run or turn on a fallback. External Linux and
 * Windows targets can be recorded for later, disabled and marked unsupported; nothing is provisioned or registered for
 * them, and the database refuses to enable them (migration 0119's CHECK).
 */

export const LAB_TARGET_ID = "linux-lab";
/** The same constants as seo-agent/app/execution/lab_placement.py (tests/lab-targets.test.ts compares the files). */
export const LAB_NODE_NAME = "worker-4";
export const LAB_NODE_SELECTOR: Readonly<Record<string, string>> = Object.freeze({ "kubernetes.io/hostname": "worker-4", "moks.io/gui": "true" });

export const OSES = ["linux", "windows"] as const;
export const CONNECTIONS = ["kubernetes-node", "external"] as const;
export const HEALTHS = ["unknown", "ready", "not_ready", "cordoned", "absent", "misconfigured", "unsupported"] as const;
export type Health = (typeof HEALTHS)[number];

export type Capability = { id: string; ok: boolean; detail: string };

const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
/** A hostname for a future external target: DNS labels only, no scheme, port, path or credentials. */
const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
/**
 * A credential reference names where a secret lives (`secret:<name>`, `vault:<path>`), never the secret itself. It is
 * stored opaque, never shown back in the admin, the logs or a Job.
 */
const CREDENTIAL_REF_RE = /^(secret|vault):[a-z0-9][a-z0-9._/-]{0,119}$/;

export const createInput = z
  .object({
    id: z.string().trim().regex(ID_RE, "id: 2 to 40 lowercase letters, digits or hyphens"),
    name: z.string().trim().min(1).max(80),
    os: z.enum(OSES),
    connection: z.enum(CONNECTIONS),
    selector: z.record(z.string().max(63), z.string().max(63)).optional(),
    hostname: z.string().trim().toLowerCase().max(253).optional(),
    credentialRef: z.string().trim().max(126).optional(),
    concurrency: z.number().int().min(1).max(16).default(1),
    timeoutSeconds: z.number().int().min(60).max(7200).default(1800),
  })
  .strict();
export type CreateInput = z.infer<typeof createInput>;

export const updateInput = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    selector: z.record(z.string().max(63), z.string().max(63)).optional(),
    hostname: z.string().trim().toLowerCase().max(253).nullable().optional(),
    credentialRef: z.string().trim().max(126).nullable().optional(),
    concurrency: z.number().int().min(1).max(16).optional(),
    timeoutSeconds: z.number().int().min(60).max(7200).optional(),
    enabled: z.boolean().optional(),
    maintenance: z.boolean().optional(),
  })
  .strict();
export type UpdateInput = z.infer<typeof updateInput>;

export const sameSelector = (a: Record<string, string> | null | undefined, b: Readonly<Record<string, string>>) => {
  const ka = Object.keys(a ?? {}).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a?.[k] === b[k]);
};

/** Whether the Lab can run Jobs on a target at all (only linux-lab, the Linux Kubernetes node target on worker-4). */
export const supported = (t: { id: string; os: string; connection: string }) => t.id === LAB_TARGET_ID && t.os === "linux" && t.connection === "kubernetes-node";

export type TargetShape = {
  id: string;
  os: string;
  connection: string;
  selector?: Record<string, string> | null;
  hostname?: string | null;
  credentialRef?: string | null;
  enabled?: boolean;
};

/** Problems with a target as it would be stored, in words; [] when it may be stored. */
export function targetProblems(t: TargetShape): string[] {
  const out: string[] = [];
  if (t.connection === "kubernetes-node") {
    if (t.id !== LAB_TARGET_ID) out.push(`Only ${LAB_TARGET_ID} can be a Kubernetes node target (D-440): Lab Jobs run only on worker-4.`);
    if (t.os !== "linux") out.push("A Kubernetes node target is Linux: Windows is a future external target only (D-405).");
    if (!sameSelector(t.selector ?? {}, LAB_NODE_SELECTOR)) {
      out.push(`Invalid selector: a Lab node target selects exactly ${Object.entries(LAB_NODE_SELECTOR).map(([k, v]) => `${k}=${v}`).join(", ")}; it cannot be widened or changed.`);
    }
    if (t.hostname) out.push("A Kubernetes node target has no hostname: the worker is found by its labels.");
    if (t.credentialRef) out.push("A Kubernetes node target needs no credential: Lab Jobs are scheduled by Kubernetes.");
  } else {
    if (t.selector && Object.keys(t.selector).length) out.push("An external target has no node selector.");
    if (!t.hostname || !HOSTNAME_RE.test(t.hostname)) out.push("An external target needs a hostname (DNS name only, no scheme, port or path).");
  }
  if (t.credentialRef && !CREDENTIAL_REF_RE.test(t.credentialRef)) {
    out.push("A credential reference names where the secret lives (secret:<name> or vault:<path>); never paste a secret here.");
  }
  if (t.enabled && !supported(t)) out.push(`Unsupported target: only ${LAB_TARGET_ID} can be enabled (D-406). ${t.os === "windows" ? "Windows" : "External targets"} are recorded for later, not run.`);
  return out;
}

/** The capabilities a target that cannot run Lab Jobs reports. */
export function unsupportedCapabilities(t: { os: string; connection: string }): Capability[] {
  return [
    { id: "k8s.node", ok: false, detail: t.connection === "external" ? "unsupported: an external target is not a Kubernetes node" : "unsupported" },
    { id: "linux.cli", ok: false, detail: t.os === "windows" ? "unsupported: a Windows target" : "unsupported: external targets are not run yet" },
    { id: "windows", ok: false, detail: "unsupported: Windows is a future external target (D-405); nothing is installed for it" },
  ];
}
