import { runtimeEnv } from "@/lib/runtime-env";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { recordLabEvidence } from "@/lib/metrics";
import {
  checkIngest,
  countersign,
  countersignKey,
  envelopeSha256,
  parseEnvelope,
  type Envelope,
  type EvidenceRow,
  type IngestRejection,
} from "./signed-evidence";

/**
 * Ingestion and reading of signed Lab evidence v3 (KAN-195, D-408). Server only.
 *
 * POST /internal/seo-agent/lab/evidence (callback token: the flow-run pod that ran the Lab check posts what the Lab
 * Manager returned). Steps, in order, each with a fixed reason when it fails:
 *  1. Shape (`parseEnvelope`), and the countersign key must exist.
 *  2. The draft exists; the envelope's subject is this draft and its article; it is fresh and not expired; every
 *     capture it names is a media row in the capture folder with the same sha256 (`checkIngest`).
 *  3. The Lab Manager confirms its own signature (POST /internal/lab/evidence/verify, agent token). When it cannot be
 *     reached nothing is stored and the caller may retry (503).
 *  4. Replay: an accepted row for the same Job UID and attempt with another envelope is refused; the same envelope
 *     again returns the stored row (idempotent).
 *  5. The row is stored, countersigned by this site. A rejection is stored too, with its reason, for the Lab page.
 *
 * Rollback: with LAB_EVIDENCE_INGEST=off nothing new is stored (readers keep working with what exists).
 */

export type IngestResult = { ok: true; evidenceId: string; replay: boolean } | { ok: false; reason: IngestRejection; evidenceId?: string };

export type IngestDeps = {
  db?: Db;
  now?: Date;
  env?: Record<string, string | undefined>;
  /** The Lab Manager's verdict on its own signature; the default asks the seo-agent. */
  verifyLab?: (envelope: Envelope) => Promise<{ valid: boolean; reason: string }>;
};

export class LabEvidenceUnavailable extends Error {}

const defaultVerify = async (envelope: Envelope) => {
  const { verifyLabEvidence } = await import("@/lib/seo-agent/client");
  try {
    return await verifyLabEvidence(envelope);
  } catch (e) {
    throw new LabEvidenceUnavailable(e instanceof Error ? e.message : "the Lab Manager did not answer");
  }
};

export async function storeEvidenceRow(db: Db, env: Envelope, raw: unknown, status: "accepted" | "rejected", reason: string | null, media: { sha256: string; mediaId: string }[], key: Buffer | null, now: Date): Promise<string> {
  const id = randomUUID();
  const sha = envelopeSha256(raw);
  const at = now.toISOString();
  const sig = status === "accepted" && key ? countersign(key, { id, envelope_sha256: sha, article_id: env.subject.article_id, revision_id: env.subject.revision_id, countersigned_at: at }) : null;
  await db.execute(sql`
    insert into lab_signed_evidence (id, article_id, revision_id, job_uid, attempt, target, mode, kind, status, reason, envelope, envelope_sha256, media, cms_sig, signed_at, expires_at, countersigned_at)
    values (${id}, ${env.subject.article_id}, ${env.subject.revision_id}, ${env.job.uid}, ${env.job.attempt}, ${env.target}, ${env.mode}, ${env.kind}, ${status}, ${reason},
            ${JSON.stringify(raw)}::jsonb, ${sha}, ${JSON.stringify(media)}::jsonb, ${sig}, ${env.times.signed_at}, ${env.times.expires_at}, ${sig ? at : null})`);
  return id;
}

export async function ingestLabEvidence(body: unknown, deps: IngestDeps = {}): Promise<IngestResult> {
  const env = await runtimeEnv(deps.env, { fresh: true });
  const now = deps.now ?? new Date();
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const draftId = typeof b.draftId === "string" ? b.draftId.slice(0, 80) : "";
  const envelope = parseEnvelope(b.envelope);
  if (!envelope || !draftId) {
    recordLabEvidence("rejected", "malformed");
    return { ok: false, reason: "malformed" };
  }
  if ((env.LAB_EVIDENCE_INGEST ?? "").toLowerCase() === "off") throw new LabEvidenceUnavailable("Lab evidence ingestion is switched off (LAB_EVIDENCE_INGEST=off).");
  const db = deps.db ?? (await getDb());
  const key = countersignKey(env);
  const refs = (Array.isArray(b.media) ? b.media : [])
    .map((m) => (m && typeof m === "object" ? (m as Record<string, unknown>) : {}))
    .filter((m) => typeof m.sha256 === "string" && typeof m.mediaId === "string" && /^[0-9a-f-]{36}$/i.test(m.mediaId as string))
    .slice(0, 10)
    .map((m) => ({ sha256: String(m.sha256), mediaId: String(m.mediaId) }));
  const reject = async (reason: IngestRejection): Promise<IngestResult> => {
    recordLabEvidence("rejected", reason);
    const id = await storeEvidenceRow(db, envelope, b.envelope, "rejected", reason, refs, null, now);
    return { ok: false, reason, evidenceId: id };
  };
  if (!key) return reject("no countersign key");
  const draft = rowsOf<{ article_id: string | null }>(await db.execute(sql`select article_id::text as article_id from seo_drafts where id::text = ${draftId} limit 1`))[0];
  if (!draft) return reject("draft not found");
  const mediaRows = new Map<string, { checksum: string | null; status: string; context: string }>();
  for (const ref of refs) {
    const row = rowsOf<{ checksum_sha256: string | null; status: string; context: string }>(
      await db.execute(sql`select checksum_sha256, status, context from media where id = ${ref.mediaId}::uuid limit 1`),
    )[0];
    if (row && row.checksum_sha256 === ref.sha256) mediaRows.set(ref.sha256, { checksum: row.checksum_sha256, status: row.status, context: row.context });
  }
  const own = checkIngest(envelope, { draftId, draftArticleId: draft.article_id, now, media: mediaRows });
  if (own) return reject(own);
  const verdict = await (deps.verifyLab ?? defaultVerify)(envelope);
  if (!verdict.valid) return reject("lab signature does not verify");
  const sha = envelopeSha256(b.envelope);
  const prior = rowsOf<{ id: string; envelope_sha256: string }>(
    await db.execute(sql`select id::text as id, envelope_sha256 from lab_signed_evidence where job_uid = ${envelope.job.uid} and attempt = ${envelope.job.attempt} and status = 'accepted' limit 1`),
  )[0];
  if (prior) {
    if (prior.envelope_sha256 === sha) return { ok: true, evidenceId: prior.id, replay: true };
    return reject("replayed");
  }
  try {
    const id = await storeEvidenceRow(db, envelope, b.envelope, "accepted", null, refs, key, now);
    recordLabEvidence("accepted", "");
    return { ok: true, evidenceId: id, replay: false };
  } catch {
    // Two posts of different envelopes for one Job attempt at once: the unique index let one in.
    return reject("replayed");
  }
}

/**
 * The internal route: 503 (retry) when the Lab Manager cannot be asked or ingestion is off; else the result. A recipe
 * run's post may carry the runner's evidence document (`recipeEvidence`) and the flow run that served it
 * (`flowRunId`): once the envelope is accepted, the run's outcome is recorded and the run linked for cost
 * (run-lifecycle.ts, KAN-218/219, D-446). That never changes this answer.
 */
export async function labEvidenceCallback(body: unknown) {
  try {
    const result = await ingestLabEvidence(body);
    const { recipeRunFinished } = await import("./run-lifecycle");
    await recipeRunFinished(body, result);
    return result;
  } catch (e) {
    if (e instanceof LabEvidenceUnavailable) {
      const { CallbackError } = await import("@/lib/seo-agent/callbacks");
      throw new CallbackError(`Lab evidence was not checked: ${e.message}`.slice(0, 300), 503, "unavailable");
    }
    throw e;
  }
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? new Date(v).toISOString() : null);

/** Evidence rows by id, for the records of one page. */
export async function evidenceRows(ids: string[], db?: Db): Promise<Map<string, EvidenceRow>> {
  const out = new Map<string, EvidenceRow>();
  const wanted = [...new Set(ids.filter((i) => /^[0-9a-f-]{36}$/i.test(i)))].slice(0, 200);
  if (!wanted.length) return out;
  db ??= await getDb();
  const rows = rowsOf<{ id: string; article_id: string | null; revision_id: string | null; status: string; envelope: unknown; envelope_sha256: string; cms_sig: string | null; countersigned_at: unknown }>(
    // KAN-206 (D-411): evidence of an article whose stages were invalidated (changed inputs, a replay) reads as
    // "invalidated", so it never counts as accepted (signed-evidence.ts). to_jsonb: still readable after a rollback of 0122.
    await db.execute(sql`select id::text as id, article_id, revision_id,
        case when (to_jsonb(lab_signed_evidence) ->> 'invalidated_at') is not null then 'invalidated' else status end as status,
        envelope, envelope_sha256, cms_sig, countersigned_at from lab_signed_evidence
      where id::text in (${sql.join(wanted.map((w) => sql`${w}`), sql`, `)})`),
  );
  for (const r of rows) {
    out.set(r.id, {
      id: r.id,
      articleId: r.article_id,
      revisionId: r.revision_id,
      status: r.status,
      envelope: typeof r.envelope === "string" ? (JSON.parse(r.envelope) as unknown) : r.envelope,
      envelopeSha256: r.envelope_sha256,
      cmsSig: r.cms_sig,
      countersignedAt: iso(r.countersigned_at),
    });
  }
  return out;
}

/** The admin Lab page's evidence summary: counts by status over a week and the latest rows (no node, no Job name). */
export type EvidenceSummary = {
  week: { accepted: number; rejected: number };
  reasons: { reason: string; n: number }[];
  recent: { id: string; status: string; reason: string | null; kind: string; target: string; mode: string; articleId: string | null; signedAt: string | null; expiresAt: string | null; createdAt: string | null }[];
};

export async function evidenceSummary(db?: Db, now = new Date()): Promise<EvidenceSummary> {
  db ??= await getDb();
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const counts = rowsOf<{ status: string; n: number | string }>(await db.execute(sql`select status, count(*) as n from lab_signed_evidence where created_at >= ${since} group by status`));
  const reasons = rowsOf<{ reason: string; n: number | string }>(
    await db.execute(sql`select reason, count(*) as n from lab_signed_evidence where created_at >= ${since} and status = 'rejected' group by reason order by count(*) desc limit 10`),
  );
  const recent = rowsOf<{ id: string; status: string; reason: string | null; kind: string; target: string; mode: string; article_id: string | null; signed_at: unknown; expires_at: unknown; created_at: unknown }>(
    await db.execute(sql`select id::text as id, status, reason, kind, target, mode, article_id, signed_at, expires_at, created_at from lab_signed_evidence order by created_at desc limit 20`),
  );
  const n = (s: string) => Number(counts.find((c) => c.status === s)?.n ?? 0);
  return {
    week: { accepted: n("accepted"), rejected: n("rejected") },
    reasons: reasons.map((r) => ({ reason: r.reason, n: Number(r.n) })),
    recent: recent.map((r) => ({ id: r.id, status: r.status, reason: r.reason, kind: r.kind, target: r.target, mode: r.mode, articleId: r.article_id, signedAt: iso(r.signed_at), expiresAt: iso(r.expires_at), createdAt: iso(r.created_at) })),
  };
}
