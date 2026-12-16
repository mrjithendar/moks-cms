import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { siteUrl } from "@/config/site";
import { log } from "../log";
import { settingsHref } from "../settings-areas";
import { claimRound } from "../tick-claim";
import type { AgentStatus } from "./endpoint";

/**
 * SEO agent outage alert (Phase 02, G-RUN-7). When the agent stops answering, orchestrator() switches to the legacy
 * path by itself (endpoint.ts): calendar drafts stop starting (pipeline.startDueDrafts) and scheduled posts are published
 * inline by the web worker (publication.ts). Nothing said so: the only sign was the admin's SEO agent status line.
 *
 * Every round (one replica, claimed on its `setting` row) this reads the agent's status as the rest of the app sees it
 * (agentStatus(), the same cached answer orchestrator() uses; it changes nothing) and keeps what it saw in the row:
 * - While the agent is found ("auto" mode, enabled), the row remembers that it has been up.
 * - When it has been down for AGENT_DOWN_ALERT_MINUTES in a row after having been up, one email goes to the editorial
 *   alert recipients (seo-intel/notify.ts sendSeoAlert). A short gap in the middle of a rollout does not send one.
 * - When it answers again after an outage that was emailed, one email says so.
 * - SEO_ORCHESTRATOR=legacy or =crewai is a decision, not an outage: nothing is sent while it is set.
 * - A deployment that has never found an agent sends nothing (there is no fallback to report).
 * - A failed email is tried again next round.
 * The row is also what the metrics scrape exports (moks_seo_agent_up, moks_seo_agent_down_seconds), so every replica
 * exports the same values and the Prometheus rule SeoAgentLegacyFallback can fire where Alertmanager is set up.
 */

export const AGENT_HEALTH_KEY = "seo_agent_health";
/** Seconds between two checks across replicas (the worker loop runs every 30 s; agentStatus() is cached 30-60 s). */
export const AGENT_HEALTH_ROUND_SECONDS = 55;
/** Minutes the agent must stay down before the email: longer than a rolling update of the agent. */
export const AGENT_DOWN_ALERT_MINUTES = 10;

export type AgentHealthState = {
  checkedAt?: string;
  /** The agent was found and used at the last check. */
  up?: boolean;
  mode?: AgentStatus["mode"];
  /** When the current state (up or down) was first seen. */
  since?: string;
  /** The agent has been found at least once (since this check was deployed). */
  seenUp?: boolean;
  /** The outage email was sent for the current outage. */
  downSent?: boolean;
  reason?: string;
};

type Deps = {
  db?: Db;
  status?: () => Promise<Pick<AgentStatus, "enabled" | "mode" | "reason">>;
  send?: (subject: string, text: string) => Promise<boolean>;
};

const minutesBetween = (a: string, b: Date) => Math.max(0, Math.floor((b.getTime() - Date.parse(a)) / 60_000));

/** The emails (pure). */
export function agentDownMessage(kind: "down" | "back", state: { since: string; reason: string }, now: Date, base = ""): { subject: string; text: string } {
  const page = `${base}${settingsHref("seo-agent")}`;
  if (kind === "down") {
    const mins = minutesBetween(state.since, now);
    return {
      subject: `SEO agent not answering for ${mins} minutes: the site is using the legacy path`,
      text: [
        `The SEO agent has not answered since ${state.since} (${mins} minutes).`,
        `Last check: ${state.reason}`,
        "",
        "Until it answers again, the site falls back to the legacy path by itself:",
        "• calendar drafts due now are not started (research, writing and images wait);",
        "• scheduled posts are published by the web worker without the agent's publish flow;",
        "• Ask the Blog, MCP and Improve are off.",
        "",
        "Nothing is lost: drafting starts again on the next round once the agent answers.",
        `SEO agent status and Check again: ${page}`,
        "One email per outage, and one when it answers again.",
      ].join("\n"),
    };
  }
  const mins = minutesBetween(state.since, now);
  return {
    subject: "SEO agent answering again",
    text: [`The SEO agent answers again (it was down for about ${mins} minutes). Drafting and the agent's publish flow resume on the next round.`, `Last check: ${state.reason}`, "", `SEO agent status: ${page}`].join("\n"),
  };
}

/**
 * One round. Returns what was decided (null: another replica has this round).
 */
export async function agentDownAlertTick(now = new Date(), deps: Deps = {}): Promise<{ up: boolean; sent: "down" | "back" | null } | null> {
  const db = deps.db ?? (await getDb());
  const claimed = await claimRound(db, AGENT_HEALTH_KEY, AGENT_HEALTH_ROUND_SECONDS);
  if (claimed === null) return null;
  const prev = claimed as AgentHealthState;
  let status: Pick<AgentStatus, "enabled" | "mode" | "reason">;
  try {
    status = await (deps.status ?? (async () => (await import("./endpoint")).agentStatus()))();
  } catch (err) {
    log.warn("SEO agent status not read", { operation: "agent_health", err });
    return null;
  }
  const up = status.enabled;
  const nowIso = now.toISOString();
  const changed = prev.up === undefined || prev.up !== up || prev.mode !== status.mode;
  const since = changed || !prev.since ? nowIso : prev.since;
  const next: AgentHealthState = {
    checkedAt: nowIso,
    up,
    mode: status.mode,
    since,
    seenUp: Boolean(prev.seenUp) || (up && status.mode === "auto"),
    downSent: up ? false : Boolean(prev.downSent) && !changed,
    reason: status.reason.slice(0, 500),
  };
  const send = deps.send ?? (async (subject: string, text: string) => (await import("../seo-intel/notify")).sendSeoAlert(subject, text));
  const trySend = async (kind: "down" | "back", s: { since: string; reason: string }) => {
    const msg = agentDownMessage(kind, s, now, siteUrl());
    const ok = await send(msg.subject, msg.text).catch((err) => {
      log.warn("SEO agent alert not sent", { operation: "agent_health", err });
      return false;
    });
    log.info(kind === "down" ? "SEO agent down" : "SEO agent back", { operation: "agent_health", outcome: ok ? "sent" : "not_sent", minutes: minutesBetween(s.since, now) });
    return ok;
  };
  let sent: "down" | "back" | null = null;
  const auto = status.mode === "auto";
  if (!up && auto && next.seenUp && !next.downSent && minutesBetween(since, now) >= AGENT_DOWN_ALERT_MINUTES) {
    if (await trySend("down", { since, reason: next.reason ?? "" })) {
      next.downSent = true;
      sent = "down";
    }
  } else if (up && auto && prev.up === false && prev.downSent && prev.since) {
    // The outage was emailed: say it is over. A failed email is not retried (the next outage email would follow it).
    if (await trySend("back", { since: prev.since, reason: next.reason ?? "" })) sent = "back";
  }
  await db.execute(sql`update setting set value = ${JSON.stringify(next)}::jsonb where key = ${AGENT_HEALTH_KEY}`);
  return { up, sent };
}

/** The last check, for the metrics scrape (null: never checked). */
export async function lastAgentHealth(db: Db): Promise<AgentHealthState | null> {
  const rows = rowsOf<{ value: AgentHealthState }>(await db.execute(sql`select value from setting where key = ${AGENT_HEALTH_KEY}`));
  return rows[0]?.value ?? null;
}
