import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { digestOf, outcomeFromRecipeEvidence } from "@/lib/lab-learning/outcomes";
import { recordOutcome } from "@/lib/lab-learning/store";
import { countersign, envelopeSha256, sha256Hex, type Envelope } from "@/lib/lab/signed-evidence";

/**
 * Replays tests/fixtures/lab-learning/replay.json (synthetic runs, KAN-218) through the same path real results would
 * take: a runner evidence document (moks.lab.recipe-evidence/1) and, for runs that executed commands, a v3 envelope;
 * `outcomeFromRecipeEvidence` maps them; `recordOutcome` stores them. A passing run also gets a countersigned evidence
 * row, as ingestion would store it. Nothing reaches the Lab, a cluster or a provider.
 */

export type Series = { name: string; recipe: string; version: number; environment: string; inputs: Record<string, unknown>; detail: string; results: string[] };
export type Fixture = { site: string; start: string; stepMinutes: number; toolchain: { image: string; os: string; arch: string; tools: Record<string, string> }; series: Series[] };

export const FIXTURE: Fixture = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "fixtures/lab-learning/replay.json"), "utf8")) as Fixture;
export const recipeDigest = (recipe: string, version: number) => digestOf(`fixture:${recipe}@${version}`);
export const imageDigest = (image: string) => `sha256:${sha256Hex(`fixture:${image}`)}`;
export const commandDigest = (s: Series) => sha256Hex(`${s.recipe} ${JSON.stringify(s.inputs)}`);

/** The runner's evidence document for one result: "P" passes; "exit:<code>:<step>", "timeout:<step>", "refused". */
export function runnerDoc(s: Series, result: string, at: Date) {
  const base = { schema: "moks.lab.recipe-evidence/1", recipe: { id: s.recipe, version: s.version, digest: recipeDigest(s.recipe, s.version) }, plan: { status: "ready", inputs: s.inputs, reasons: [] as string[] }, startedAt: Math.floor(at.getTime() / 1000), durationMs: 4200, session: "clean" };
  if (result === "P") return { ...base, outcome: "passed", steps: [{ id: "step", kind: "run", status: "passed", exitCode: 0 }] };
  if (result === "refused") return { ...base, plan: { ...base.plan, status: "refused", reasons: [s.detail] }, outcome: "refused", steps: [] };
  const [cat, a, b] = result.split(":");
  if (cat === "exit") return { ...base, outcome: "failed", steps: [{ id: b, kind: "run", status: "failed", exitCode: Number(a), detail: s.detail }] };
  if (cat === "timeout") return { ...base, outcome: "error", steps: [{ id: a, kind: "browser", status: "error", exitCode: null, detail: s.detail }] };
  throw new Error(`unknown fixture result ${result}`);
}

export function envelopeFor(s: Series, runId: string, result: string, at: Date, tc = FIXTURE.toolchain): Envelope {
  const [target, mode, kind] = s.environment.split("/");
  const failed = result !== "P";
  return {
    v: 3,
    record_schema: 2,
    kid: { scheme: "run-hmac-sha256", target: target!, job_uid: runId, attempt: 1 },
    subject: { article_id: null, revision_id: null },
    target: target!,
    mode: mode!,
    kind: kind as Envelope["kind"],
    job: { name: `seo-lab-${runId}`, uid: runId, attempt: 1, node: null },
    image_digest: imageDigest(tc.image),
    recipe_digest: recipeDigest(s.recipe, s.version),
    os: tc.os,
    arch: tc.arch,
    emulated: false,
    emulators: [],
    runtime_class: null,
    api_token: false,
    tools: tc.tools,
    times: { created_at: at.toISOString(), finished_at: at.toISOString(), duration_ms: 4200, signed_at: at.toISOString(), expires_at: new Date(at.getTime() + 30 * 86_400_000).toISOString() },
    items: [{ block: null, command_sha256: commandDigest(s), exit_code: failed ? Number(result.split(":")[1]) || 1 : 0, timed_out: result.startsWith("timeout"), output_sha256: sha256Hex(`out-${result}`), output_chars: 10 }],
    media: [],
    cleanup: { job_deleted: true },
    lab_sig: sha256Hex(`fixture-sig-${runId}`),
  };
}

/** Store an accepted, countersigned evidence row for an envelope (as evidence-ingest.ts does) and return its id. */
export async function storeEvidence(db: Db, env: Envelope, key: Buffer, at: Date): Promise<string> {
  const id = randomUUID();
  const sha = envelopeSha256(env);
  const when = at.toISOString();
  const sig = countersign(key, { id, envelope_sha256: sha, article_id: null, revision_id: null, countersigned_at: when });
  await db.execute(sql`insert into lab_signed_evidence (id, article_id, revision_id, job_uid, attempt, target, mode, kind, status, reason, envelope, envelope_sha256, media, cms_sig, signed_at, expires_at, countersigned_at)
    values (${id}, null, null, ${env.job.uid}, 1, ${env.target}, ${env.mode}, ${env.kind}, 'accepted', null, ${JSON.stringify(env)}::jsonb, ${sha}, '[]'::jsonb, ${sig}, ${env.times.signed_at}, ${env.times.expires_at}, ${when})`);
  return id;
}

export type Replayed = { series: string; index: number; result: string; outcomeId: string; at: Date; envelope: Envelope | null; evidenceId: string | null };

/** Replay every series of the fixture into the database, in time order. */
export async function replay(db: Db, key: Buffer, fixture: Fixture = FIXTURE): Promise<Replayed[]> {
  const out: Replayed[] = [];
  let n = 0;
  for (const s of fixture.series) {
    for (const [i, result] of s.results.entries()) {
      const at = new Date(Date.parse(fixture.start) + n++ * fixture.stepMinutes * 60_000);
      const runId = `${s.name}-${i}`;
      const doc = runnerDoc(s, result, at);
      const envelope = result === "refused" ? null : envelopeFor(s, runId, result, at, fixture.toolchain);
      const evidenceId = envelope && result === "P" ? await storeEvidence(db, envelope, key, at) : null;
      const input = outcomeFromRecipeEvidence(doc, {
        site: fixture.site,
        runId,
        envelope,
        evidenceId,
        environment: s.environment,
        toolchain: { ...fixture.toolchain, image: imageDigest(fixture.toolchain.image) },
      });
      if (!input) throw new Error(`fixture ${runId} did not map`);
      const { id } = await recordOutcome(input, { db });
      out.push({ series: s.name, index: i, result, outcomeId: id, at, envelope, evidenceId });
    }
  }
  return out;
}
