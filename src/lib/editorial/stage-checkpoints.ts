import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import type { Actor } from "../posts";
import { CallbackError } from "../seo-agent/callbacks";
import { AgentError, replayRun, type AgentDeps } from "../seo-agent/client";

/**
 * KAN-206 (D-411): the stage ledger of flow runs (table seo_flow_stage_checkpoints, migration 0122) and a person's replay
 * of one stage.
 *
 * The agent (seo-agent app/workflows/stages.py) records each stage attempt through the callback below: started, then
 * committed with what it made (output_ref, never content). A resumed attempt reuses a committed stage whose input digest
 * is unchanged; a changed digest invalidates that stage and every later one (rows are kept, marked invalidated), and the
 * Lab evidence signed for the revision those stages made is marked invalidated too (lab/evidence-ingest.ts then reads it
 * as not accepted); evidence of the article's other revisions is kept.
 * A side effect is committed once per idempotency key (a partial unique index): a callback delivered twice, or a retried
 * attempt, records it once. An effect that started and was never confirmed is `uncertain` until a person reconciles it.
 *
 * Replay (admin route /api/admin/editorial/runs/{id}/replay): invalidates the chosen stage and the ones after it, writes
 * the audit entry in the same transaction, then asks the agent for a new run in the same lineage. The replayed stages
 * save new content, so a publication approval given before no longer matches editorial_content_hash and the item reads
 * approval_stale (eligibility.ts): a replay can never publish what was approved earlier, nor what nobody approved.
 */
export const STAGE_STATUSES = ["started", "committed", "uncertain", "reconciled", "invalidated"] as const;
export type StageStatus = (typeof STAGE_STATUSES)[number];
const DONE: readonly StageStatus[] = ["committed", "reconciled"];
const STAGE = /^[a-z0-9_.:-]{1,80}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const EFFECT = /^[a-z0-9_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A ledger row as the agent reads it (snake_case, like the table). */
export type StageRow = {
  id: string;
  lineage: string;
  run_id: string;
  stage: string;
  stage_order: number;
  attempt: number;
  input_digest: string;
  idempotency_key: string | null;
  effect: string | null;
  article_id: string | null;
  output_ref: Record<string, unknown>;
  status: StageStatus;
  invalidated_reason: string | null;
  created_at: string | null;
};

export class StageReplayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = "invalid",
  ) {
    super(message);
  }
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? new Date(v).toISOString() : null);
const json = (v: unknown) => ((typeof v === "string" ? JSON.parse(v) : v) ?? {}) as Record<string, unknown>;
const toRow = (r: Record<string, unknown>): StageRow => ({
  id: String(r.id),
  lineage: String(r.lineage),
  run_id: String(r.run_id),
  stage: String(r.stage),
  stage_order: Number(r.stage_order),
  attempt: Number(r.attempt),
  input_digest: String(r.input_digest),
  idempotency_key: (r.idempotency_key as string | null) ?? null,
  effect: (r.effect as string | null) ?? null,
  article_id: (r.article_id as string | null) ?? null,
  output_ref: json(r.output_ref),
  status: r.status as StageStatus,
  invalidated_reason: (r.invalidated_reason as string | null) ?? null,
  created_at: iso(r.created_at),
});
const COLUMNS = sql`id::text as id, lineage, run_id, stage, stage_order, attempt, input_digest, idempotency_key, effect, article_id, output_ref, status, invalidated_reason, created_at`;
const isUnique = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
};

async function find(db: Db, a: { lineage: string; stage: string; run_id: string; attempt: number }): Promise<StageRow | null> {
  const [r] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select ${COLUMNS} from seo_flow_stage_checkpoints where lineage = ${a.lineage} and stage = ${a.stage} and run_id = ${a.run_id} and attempt = ${a.attempt}`),
  );
  return r ? toRow(r) : null;
}

export async function effectByKey(db: Db, key: string): Promise<StageRow | null> {
  const [r] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select ${COLUMNS} from seo_flow_stage_checkpoints where idempotency_key = ${key} and status in ('committed', 'reconciled') order by (status = 'committed') desc, created_at limit 1`),
  );
  return r ? toRow(r) : null;
}

/** Records a stage attempt as started. Starting the same attempt twice returns the row already there. */
export async function startStage(db: Db, a: Omit<StageRow, "id" | "status" | "output_ref" | "invalidated_reason" | "created_at">): Promise<StageRow> {
  await db.execute(sql`
    insert into seo_flow_stage_checkpoints (lineage, run_id, stage, stage_order, attempt, input_digest, idempotency_key, effect, article_id)
    values (${a.lineage}, ${a.run_id}, ${a.stage}, ${a.stage_order}, ${a.attempt}, ${a.input_digest}, ${a.idempotency_key}, ${a.effect}, ${a.article_id})
    on conflict (lineage, stage, run_id, attempt) do nothing`);
  return (await find(db, a))!;
}

/**
 * Commits a stage attempt with what it made. A second commit of the same attempt (a callback delivered twice), or a
 * commit of an effect another attempt already committed under the same idempotency key, changes nothing and returns the
 * first one's output with duplicate: true.
 */
export async function commitStage(db: Db, a: { lineage: string; stage: string; run_id: string; attempt: number; output_ref: Record<string, unknown> }): Promise<StageRow & { duplicate: boolean }> {
  const row = await find(db, a);
  if (!row) throw new CallbackError("No such stage attempt.", 404, "not_found");
  if (DONE.includes(row.status)) return { ...row, duplicate: true };
  const asDuplicate = async (first: StageRow) => {
    await db.execute(sql`update seo_flow_stage_checkpoints set status = 'reconciled', output_ref = ${JSON.stringify(first.output_ref)}::jsonb, updated_at = now() where id = ${row.id}`);
    return { ...row, status: "reconciled" as const, output_ref: first.output_ref, duplicate: true };
  };
  if (row.idempotency_key) {
    const first = await effectByKey(db, row.idempotency_key);
    if (first && first.id !== row.id) return asDuplicate(first);
  }
  try {
    await db.execute(sql`update seo_flow_stage_checkpoints set status = 'committed', output_ref = ${JSON.stringify(a.output_ref)}::jsonb, updated_at = now() where id = ${row.id}`);
  } catch (e) {
    // Two attempts committed the same effect at once: the partial unique index kept the first.
    if (!isUnique(e) || !row.idempotency_key) throw e;
    return asDuplicate((await effectByKey(db, row.idempotency_key))!);
  }
  return { ...row, status: "committed", output_ref: a.output_ref, duplicate: false };
}

export async function markStage(db: Db, a: { lineage: string; stage: string; run_id: string; attempt: number; status: StageStatus; output_ref?: Record<string, unknown> | null; resolvedBy?: string | null }) {
  const ref = a.output_ref ? JSON.stringify(a.output_ref) : null;
  await db.execute(sql`
    update seo_flow_stage_checkpoints set status = ${a.status}, output_ref = coalesce(${ref}::jsonb, output_ref), updated_at = now(),
      invalidated_at = case when ${a.status}::text = 'invalidated' then now() else invalidated_at end,
      invalidated_reason = case when ${a.status}::text = 'invalidated' then coalesce(invalidated_reason, 'reconciled_absent') else invalidated_reason end,
      resolved_by = coalesce(${a.resolvedBy ?? null}::text, resolved_by)
    where lineage = ${a.lineage} and stage = ${a.stage} and run_id = ${a.run_id} and attempt = ${a.attempt}`);
}

/** The latest valid (not invalidated) attempt of each stage of a lineage, in stage order. */
export async function latestStages(db: Db, lineage: string): Promise<StageRow[]> {
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select distinct on (stage) ${COLUMNS} from seo_flow_stage_checkpoints where lineage = ${lineage} and status <> 'invalidated' order by stage, created_at desc, attempt desc`),
  ).map(toRow);
  return rows.sort((x, y) => x.stage_order - y.stage_order || x.stage.localeCompare(y.stage));
}

/**
 * Marks a lineage's stages from `fromOrder` on invalidated (kept, never deleted), and the Lab evidence they make stale.
 * Evidence is invalidated per revision: where the invalidated stages name the draft they made (output_ref.draftId, the
 * revision id Lab evidence is signed for), only that article's evidence for those drafts, and its evidence signed for no
 * revision, is marked; evidence of the article's other revisions stays accepted. Where no invalidated stage names a draft,
 * the article's evidence is marked as a whole. Returns how many stage rows it marked.
 */
export async function invalidateFrom(db: Db, lineage: string, fromOrder: number, reason: string): Promise<number> {
  const marked = rowsOf<{ article_id: string | null; draft_id: string | null }>(
    await db.execute(sql`
      update seo_flow_stage_checkpoints set status = 'invalidated', invalidated_reason = ${reason.slice(0, 120)}, invalidated_at = now(), updated_at = now()
      where lineage = ${lineage} and stage_order >= ${fromOrder} and status <> 'invalidated' returning article_id, output_ref->>'draftId' as draft_id`),
  );
  const revisions = new Map<string, Set<string>>();
  for (const m of marked) {
    if (!m.article_id) continue;
    const set = revisions.get(m.article_id) ?? new Set<string>();
    if (m.draft_id) set.add(m.draft_id);
    revisions.set(m.article_id, set);
  }
  for (const [article, drafts] of revisions) {
    const scope = drafts.size ? sql` and (revision_id is null or revision_id in (${sql.join([...drafts].map((x) => sql`${x}`), sql`, `)}))` : sql``;
    await db.execute(sql`
      update lab_signed_evidence set invalidated_at = now(), invalidated_reason = ${reason.slice(0, 120)}
      where article_id = ${article} and invalidated_at is null${scope}`);
  }
  if (marked.length) log.info("stage checkpoints invalidated", { operation: "flow_stage_ledger", outcome: "invalidated", count: marked.length });
  return marked.length;
}

export async function countUncertain(db: Db): Promise<number> {
  const [r] = rowsOf<{ n: number | string }>(await db.execute(sql`select count(*) as n from seo_flow_stage_checkpoints where status = 'uncertain'`));
  return Number(r?.n ?? 0);
}

// --- The agent's callback ---------------------------------------------------------------------------------------------

const key = { lineage: z.string().min(1).max(120), stage: z.string().regex(STAGE), run_id: z.string().min(1).max(80), attempt: z.number().int().min(1).max(1000) };
const ref = z.record(z.string(), z.unknown()).refine((v) => JSON.stringify(v).length <= 4000, "output_ref is too large");
const opSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("start"),
    ...key,
    stage_order: z.number().int().min(0).max(1000),
    input_digest: z.string().regex(DIGEST),
    idempotency_key: z.string().min(1).max(200).nullable().default(null),
    effect: z.string().regex(EFFECT).nullable().default(null),
    article_id: z.string().min(1).max(80).nullable().default(null),
  }),
  z.object({ op: z.literal("commit"), ...key, output_ref: ref }),
  z.object({ op: z.literal("mark"), ...key, status: z.enum(STAGE_STATUSES), output_ref: ref.nullable().default(null) }),
  z.object({ op: z.literal("latest"), lineage: key.lineage }),
  z.object({ op: z.literal("invalidate"), lineage: key.lineage, from_order: z.number().int().min(0).max(1000), reason: z.string().min(1).max(120) }),
  z.object({ op: z.literal("effect"), idempotency_key: z.string().min(1).max(200) }),
  z.object({ op: z.literal("count_uncertain") }),
]);

/** POST /flows/stage-checkpoints — the agent's stage ledger. `{op, ...}` → `{result}`. */
export async function stageCheckpointCallback(body: unknown, opts: { db?: Db } = {}) {
  const parsed = opSchema.safeParse(body ?? {});
  if (!parsed.success) throw new CallbackError(`Invalid request: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 3).join("; ")}`, 400, "invalid");
  const db = opts.db ?? (await getDb());
  const b = parsed.data;
  switch (b.op) {
    case "start": {
      return { result: await startStage(db, b) };
    }
    case "commit":
      return { result: await commitStage(db, b) };
    case "mark":
      await markStage(db, b);
      return { result: null };
    case "latest":
      return { result: await latestStages(db, b.lineage) };
    case "invalidate":
      return { result: await invalidateFrom(db, b.lineage, b.from_order, b.reason) };
    case "effect":
      return { result: await effectByKey(db, b.idempotency_key) };
    case "count_uncertain":
      return { result: await countUncertain(db) };
  }
}

// --- Replay and reconciliation (admin) ---------------------------------------------------------------------------------

type RunRow = { run_id: string; flow_name: string; status: string; idempotency_key: string | null; trigger_run_id: string | null };

/** run:<id>; a person's retry or a replay continues the lineage of the run it repeats (as the agent's lineage_of). */
export function lineageOfRun(run: Pick<RunRow, "run_id" | "idempotency_key" | "trigger_run_id">): string {
  const k = run.idempotency_key ?? "";
  return `run:${(k.startsWith("retry:") || k.startsWith("replay:")) && run.trigger_run_id ? run.trigger_run_id : run.run_id}`;
}

async function runOf(db: Db, runId: string): Promise<RunRow> {
  if (!UUID.test(runId)) throw new StageReplayError("Run not found.", 404, "not_found");
  const [run] = rowsOf<RunRow>(
    await db.execute(sql`select run_id::text as run_id, flow_name, status, idempotency_key, (to_jsonb(seo_flow_runs) ->> 'trigger_run_id') as trigger_run_id from seo_flow_runs where run_id::text = ${runId}`),
  );
  if (!run) throw new StageReplayError("Run not found.", 404, "not_found");
  return run;
}

export type ReplayHistoryEntry = { at: string | null; actor: string; action: string; detail: Record<string, unknown> | null };

/** GET: the run's stages (every attempt, invalidated ones included) and its replay and reconciliation history. */
export async function stageReplayView(runId: string, opts: { db?: Db } = {}) {
  const db = opts.db ?? (await getDb());
  const run = await runOf(db, runId);
  const lineage = lineageOfRun(run);
  const stages = rowsOf<Record<string, unknown>>(await db.execute(sql`select ${COLUMNS} from seo_flow_stage_checkpoints where lineage = ${lineage} order by stage_order, created_at`)).map(toRow);
  const history = rowsOf<{ created_at: unknown; actor: string; action: string; detail: Record<string, unknown> | null }>(
    await db.execute(sql`select created_at, actor, action, detail from audit_log where action in ('editorial.run.replay', 'editorial.run.reconcile') and target = ${runId} order by created_at desc limit 50`),
  ).map((h) => ({ at: iso(h.created_at), actor: h.actor, action: h.action, detail: h.detail }));
  return { run: { id: run.run_id, flow: run.flow_name, status: run.status }, lineage, stages, history };
}

const ACTIVE = ["queued", "running", "retrying"];

/**
 * A person's replay of one stage of an ended run: invalidates that stage and every later one (and their articles' Lab
 * evidence) and records the audit entry in one transaction, then asks the agent for the new run. Refused while the run
 * is going, for a stage the run has no checkpoint of, and while an effect of the run waits for reconciliation.
 */
export async function requestStageReplay(runId: string, input: { stage: string; reason: string }, actor: Actor, opts: { db?: Db; deps?: AgentDeps } = {}) {
  const db = opts.db ?? (await getDb());
  if (!STAGE.test(input.stage)) throw new StageReplayError("Unknown stage.", 400);
  const run = await runOf(db, runId);
  if (ACTIVE.includes(run.status)) throw new StageReplayError("The run is still going; replay a stage once it has ended.", 409, "conflict");
  const lineage = lineageOfRun(run);
  const stages = await latestStages(db, lineage);
  const target = stages.find((s) => s.stage === input.stage);
  if (!target) throw new StageReplayError("This run has no checkpoint for that stage, so there is nothing to replay from.", 404, "not_found");
  const uncertain = stages.filter((s) => s.status === "uncertain");
  if (uncertain.length) throw new StageReplayError(`Reconcile the ${uncertain.map((s) => s.stage).join(", ")} stage first: its side effect was never confirmed.`, 409, "needs_reconciliation");
  const replayId = crypto.randomUUID();
  const invalidated = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const n = await invalidateFrom(t, lineage, target.stage_order, `replay:${replayId}`);
    await audit(actor, "editorial.run.replay", runId, { flow: run.flow_name, stage: input.stage, reason: input.reason.slice(0, 300) || null, replayId, invalidated: n }, { db: t });
    return n;
  });
  try {
    const next = await replayRun(runId, { stage: input.stage, key: replayId, actor: actor.label.slice(0, 200) }, opts.deps);
    return { replayId, stage: input.stage, invalidated, run: { id: next.run_id, status: next.status, existing: Boolean(next.existing) }, agentError: null };
  } catch (e) {
    if (!(e instanceof AgentError)) throw e;
    // The stages stay invalidated (the next run of this lineage runs them again); a person can press Replay again.
    log.warn("stage replay not started by the agent", { operation: "flow_stage_replay", outcome: "agent_error", status: e.status });
    return { replayId, stage: input.stage, invalidated, run: null, agentError: e.message };
  }
}

/**
 * A person's reconciliation of an effect nobody could confirm (status uncertain): `happened` (it is recorded as made;
 * a resume reuses it) or `not_happened` (invalidated; the stage runs again under the same idempotency key). Audited.
 */
export async function resolveUncertainStage(runId: string, input: { stage: string; outcome: "happened" | "not_happened"; note: string }, actor: Actor, opts: { db?: Db } = {}) {
  const db = opts.db ?? (await getDb());
  const run = await runOf(db, runId);
  const lineage = lineageOfRun(run);
  const row = (await latestStages(db, lineage)).find((s) => s.stage === input.stage && s.status === "uncertain");
  if (!row) throw new StageReplayError("That stage has no side effect waiting for reconciliation.", 404, "not_found");
  await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    await markStage(t, { ...row, status: input.outcome === "happened" ? "reconciled" : "invalidated", output_ref: input.outcome === "happened" ? { ...row.output_ref, reconciledBy: "person" } : null, resolvedBy: actor.label.slice(0, 200) });
    await audit(actor, "editorial.run.reconcile", runId, { stage: input.stage, effect: row.effect, outcome: input.outcome, note: input.note.slice(0, 300) || null }, { db: t });
  });
  return { stage: input.stage, outcome: input.outcome };
}
