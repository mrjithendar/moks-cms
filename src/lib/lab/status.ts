import type { LabStatus } from "@/lib/seo-agent/client";
import type { EvidenceSummary } from "./evidence-ingest";

/**
 * The admin Lab page's live part (KAN-197, D-409): the Lab target's worker, the queue of Lab Jobs, signed-evidence state
 * and the alerts that watch them. Read-only. Nothing here can show a password, SSH or RDP key, token or other secret:
 * `redactCredentials` drops any such field from what the agent answers before the page sees it, and the desktop link
 * is shown only when it is a plain https address with no credentials in it.
 */

/** Field names that may carry a credential; their values never reach the page. */
const SECRET_KEY = /(pass(word|wd|phrase)?|secret|token|credential|private[-_]?key|api[-_]?key|ssh|rdp|vnc|cookie|authorization|kubeconfig)/i;

/** A deep copy without any field whose name looks like it holds a credential. */
export function redactCredentials<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => redactCredentials(v)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (!SECRET_KEY.test(k)) out[k] = redactCredentials(v);
    return out as T;
  }
  return value;
}

/**
 * The link to authorised desktop access for the Lab worker (an access proxy such as a zero-trust gateway that asks the
 * person to sign in): LAB_DESKTOP_URL. Shown only when it is https, has no user name or password in it and no query or
 * fragment (which could carry a token). Nothing is stored: the proxy does its own sign-in.
 */
export function desktopLink(env: Record<string, string | undefined> = process.env): string | null {
  const raw = (env.LAB_DESKTOP_URL ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** The alerts that watch the Lab (k8s-deployments PrometheusRule `seo-lab`; see D-409). Listed so the page says what is watched. */
export const LAB_ALERTS = [
  { name: "LabNodeUnavailable", when: "The Lab worker is not Ready, cordoned, or has not joined for 5 minutes; Lab Jobs wait and never move to another worker." },
  { name: "LabQueueBacklog", when: "Lab Jobs have waited to start for more than 10 minutes, or runs in flight stay above the limit." },
  { name: "LabJobFailures", when: "Lab runs did not start, timed out or found the Lab unavailable more than 3 times in 30 minutes." },
  { name: "LabEvidenceRejected", when: "This site refused signed Lab evidence in the last hour (tampered, stale, replayed or with a missing capture)." },
] as const;

export type LabLive = {
  status: LabStatus | null;
  statusError: string | null;
  evidence: EvidenceSummary | null;
  evidenceError: string | null;
  desktop: string | null;
};

export async function loadLabLive(deps: { status?: () => Promise<LabStatus>; evidence?: () => Promise<EvidenceSummary>; env?: Record<string, string | undefined> } = {}): Promise<LabLive> {
  const status = deps.status ?? (async () => (await import("@/lib/seo-agent/client")).labStatus());
  const evidence = deps.evidence ?? (async () => (await import("./evidence-ingest")).evidenceSummary());
  const [s, e] = await Promise.allSettled([status(), evidence()]);
  const why = (r: PromiseRejectedResult, what: string) => `${what}: ${r.reason instanceof Error ? r.reason.message.slice(0, 200) : "no answer"}`;
  return {
    status: s.status === "fulfilled" ? redactCredentials(s.value) : null,
    statusError: s.status === "rejected" ? why(s, "The SEO agent did not answer") : null,
    evidence: e.status === "fulfilled" ? redactCredentials(e.value) : null,
    evidenceError: e.status === "rejected" ? why(e, "Signed evidence could not be read") : null,
    desktop: desktopLink(deps.env),
  };
}
