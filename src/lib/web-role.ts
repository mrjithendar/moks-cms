/**
 * What this server process does (D-114, docs/seo/EXECUTION.md "Web roles"), from WEB_ROLE:
 * - "all" (default): serves pages, runs the background worker and answers the SEO agent's callbacks;
 * - "web": serves pages only, so nothing long-running runs in the process that answers readers;
 * - "worker": the background worker (publishing, the job queue, backups) and the agent's callbacks, which is where the
 *   web app does a flow's heavy work (crawls, syncs, feed fetches, images). Give it no public traffic.
 * A "web" deployment needs at least one "worker", or scheduled posts, jobs and flows' callbacks never happen.
 */
export const WEB_ROLES = ["all", "web", "worker"] as const;
export type WebRole = (typeof WEB_ROLES)[number];

export function webRole(env: Record<string, string | undefined> = process.env): WebRole {
  const v = env.WEB_ROLE?.trim().toLowerCase() || "all";
  if ((WEB_ROLES as readonly string[]).includes(v)) return v as WebRole;
  // A typo must not quietly put the background work back beside readers' requests.
  throw new Error(`WEB_ROLE is ${WEB_ROLES.join(", ")}, not ${JSON.stringify(v)}`);
}

export const runsBackgroundWork = (role: WebRole) => role !== "web";
export const servesReaders = (role: WebRole) => role !== "worker";
