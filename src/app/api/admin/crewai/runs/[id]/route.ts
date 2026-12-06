import { z } from "zod";
import { flowInfo, rerunBlocked } from "@/lib/crewai/flows";
import { runDetail } from "@/lib/crewai/runs";
import { ACTIVE_STATUSES } from "@/lib/crewai/flows";
import { AgentError, cancelRun, kickoff, retryRun, type FlowName } from "@/lib/seo-agent/client";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const RETRYABLE = ["retrying", "failed", "timed_out", "cancelled"];

const action = z.discriminatedUnion("action", [
  // Inputs are checked by the agent against the flow's own input model (422 with the reason when they do not fit).
  z.object({ action: z.literal("rerun"), inputs: z.record(z.string(), z.unknown()).optional() }),
  z.object({ action: z.literal("cancel") }),
  // D-176: a run waiting to retry starts its next attempt now; D-183: a failed, timed-out or cancelled run starts once more
  // as a new run with the same inputs, linked to it (the agent's POST /flows/runs/{id}/retry).
  z.object({ action: z.literal("retry") }),
]);

function agentError(e: unknown): never {
  if (e instanceof AgentError) throw new SeoApiError(e.message, [403, 404, 409, 422, 429].includes(e.status) ? e.status : 503, "agent");
  throw e;
}

/** GET /api/admin/crewai/runs/{id} — one run with its steps, cost per agent and model, parent and child runs. */
export const GET = seoRoute<{ id: string }>("crewai-run", {}, async (_req, _ctx, p) => {
  const run = UUID.test(p.id) ? await runDetail(p.id) : null;
  if (!run) throw new SeoApiError("Run not found.", 404, "not_found");
  return json({ run });
});

/**
 * POST /api/admin/crewai/runs/{id} — {action: "rerun", inputs?} starts the run's flow again as a manual run (same inputs
 * unless edited); {action: "cancel"} stops a queued, running or retrying run; {action: "retry"} starts a retrying run's next
 * attempt now (D-176), or a failed, timed-out or cancelled run once more as a new linked run (D-183, Workflows). All go
 * through the SEO agent and are audit-logged.
 * Drafting, publish and per-story news runs are not started from here (lib/crewai/flows.ts rerunBlocked).
 */
export const POST = seoRoute<{ id: string }>("crewai-run-action", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx, p) => {
  const b = parse(action, ctx.body ?? {});
  const run = UUID.test(p.id) ? await runDetail(p.id) : null;
  if (!run) throw new SeoApiError("Run not found.", 404, "not_found");
  if (b.action === "cancel") {
    if (!ACTIVE_STATUSES.includes(run.status)) throw new SeoApiError("This run has already finished.", 409, "finished");
    try {
      const r = await cancelRun(run.runId);
      await ctx.audit("crewai.cancel", run.runId, { flow: run.flow, number: run.number });
      return json(r);
    } catch (e) {
      agentError(e);
    }
  }
  if (b.action === "retry") {
    if (!RETRYABLE.includes(run.status)) throw new SeoApiError("Only a run waiting to retry, or one that failed, timed out or was cancelled, can be retried; re-run a succeeded run instead.", 409, "not_retrying");
    // A new run follows the flow's start rules, like a re-run (drafting and publish runs start from their own pages). A
    // flow this console's list does not know yet (a workflow newer than it) is left to the agent, which refuses an
    // approval-only, console-only or unknown flow itself (seo-agent app/flows check_kickoff).
    const blocked = run.status === "retrying" || flowInfo(run.flow).group === "Other" ? null : rerunBlocked(run.flow);
    if (blocked) throw new SeoApiError(blocked, 409, "not_rerunnable");
    try {
      const r = await retryRun(run.runId, ctx.actor.label);
      await ctx.audit("crewai.retry", run.runId, { flow: run.flow, number: run.number, status: run.status, attempt: run.execution.attempt + 1, newRunId: r.run_id === run.runId ? null : r.run_id, existing: r.existing ?? false });
      return json({ runId: r.run_id, status: r.status, existing: r.existing ?? false }, r.run_id !== run.runId && !r.existing ? 202 : 200);
    } catch (e) {
      agentError(e);
    }
  }
  const blocked = rerunBlocked(run.flow);
  if (blocked) throw new SeoApiError(blocked, 409, "not_rerunnable");
  const inputs = b.action === "rerun" && b.inputs ? b.inputs : run.inputs;
  try {
    const r = await kickoff(run.flow as FlowName, inputs, { triggeredBy: "manual", actor: ctx.actor.label });
    await ctx.audit("crewai.rerun", run.runId, { flow: run.flow, number: run.number, newRunId: r.run_id, existing: r.existing, editedInputs: Boolean(b.action === "rerun" && b.inputs) });
    return json({ runId: r.run_id, status: r.status, existing: r.existing }, r.existing ? 200 : 202);
  } catch (e) {
    agentError(e);
  }
});
