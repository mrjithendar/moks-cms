import { audit } from "../audit";
import { log } from "../log";
import { moduleState } from "../modules";
import { PostError, type Actor } from "../posts";
import { AgentError, kickoff } from "../seo-agent/client";
import { assertBackupCanStart, requestBackup, type BackupRun } from "./service";

export type ManualBackup = { via: "crewai"; runId: string } | { via: "direct"; run: BackupRun; flowProblem: string | null };

/**
 * Admin → Backups → Back up now (D-115). With the SEO agent, the click starts the CrewAI flow backup_flow, the one the
 * website-full-backup schedule runs: the flow asks this web app for the backup (callbacks.ts), follows it and reports
 * it, and its run page says what happened. Without the SEO agent, or when the agent does not start the flow
 * (unreachable, switched off, an error), the backup is queued here directly: a backup is never refused because CrewAI
 * is down.
 */
export async function startManualBackup(type: "full" | "database", actor: Actor): Promise<ManualBackup> {
  await assertBackupCanStart(actor);
  let flowProblem: string | null = null;
  if ((await moduleState("seo-agent")).installed) {
    try {
      const r = await kickoff("backup_flow", { type }, { actor: actor.label });
      // The agent runs one backup_flow at a time and answers with that one. A run still reporting the last backup makes
      // no new one, so say so rather than show it as the answer to this click.
      if (r.existing) throw new PostError("The Website backup flow is still running, so no new backup was started. See AI & automation → Runs, and try again when it has finished.", 409);
      await audit(actor, "backup.request", r.run_id, { type, trigger: "manual", flow: "backup_flow" });
      return { via: "crewai", runId: r.run_id };
    } catch (error) {
      if (!(error instanceof AgentError)) throw error;
      flowProblem = error.message;
      log.warn("backup flow did not start; queueing the backup directly", { operation: "backup", status: error.status, reason: error.message });
    }
  }
  return { via: "direct", run: await requestBackup(type, "manual", { actor, label: actor.label }), flowProblem };
}
