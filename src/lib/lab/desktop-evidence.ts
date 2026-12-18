import { createHash, createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { runtimeEnv } from "@/lib/runtime-env";
import { recordLabEvidence } from "@/lib/metrics";
import { findSecrets } from "@/lib/crewai/bundle/model";
import { currentRevision } from "@/lib/editorial/claim-pilot";
import {
  DESKTOP_MODE,
  DESKTOP_SOURCE,
  DESKTOP_TARGET,
  EVIDENCE_VERSION,
  canonicalJson,
  checkIngest,
  commandSha256,
  countersignKey,
  countersignatureValid,
  desktopRevisionOf,
  envelopeSha256,
  parseEnvelope,
  sha256Hex,
  type Envelope,
  type EvidenceMedia,
  type IngestRejection,
} from "./signed-evidence";
import { LabEvidenceUnavailable, storeEvidenceRow } from "./evidence-ingest";
import { deriveStill } from "@/lib/lab-brand/derive";
import { BrandError, DEFAULT_BRAND, type BrandSettings } from "@/lib/lab-brand/settings";

/**
 * KAN-252 (D-452): evidence from the worker-4 Lab desktop, the only Lab since D-444, bound to the exact draft revision.
 *
 * The site owner (or a session on the desktop) runs a harmless experiment locally and submits it with an API key whose
 * only scope is `lab:evidence-submit` (Admin → API keys; admins only). Two calls, both under /api/v1/lab/evidence:
 *  - GET  …/drafts/{draftId}: the draft's status and current revision ("sha256:" + SHA-256 of its body_mdx, the same
 *    binding as the claim pilot, KAN-238), so the submission can name the revision it was run for.
 *  - POST …: { draftId, revision, run: { id, title, startedAt, finishedAt, os, arch, tools }, items: [{ command,
 *    output, exitCode, timedOut }], media: [{ filename, alt, mimeType, data (base64), checked: true }] }.
 *
 * Steps, in order, each with a fixed reason when it fails (stored as a rejected row, so it shows on the Lab page and
 * on the draft's review page):
 *  1. Shape (zod; a body that fails it is refused with 400 and stores nothing).
 *  2. Sensitive content: a command, output, title or alt text that looks like a credential ("sensitive content"). Only
 *     hashes of a refused submission are stored.
 *  3. The countersign key exists; the draft exists and is still open (not published, rejected or superseded); the
 *     revision named is the draft's revision now ("revision changed" otherwise).
 *  4. Replay: the run id is the Job uid ("desktop:" + run id). The same request again returns the stored row; another
 *     request for the same run is refused ("replayed").
 *  5. Fresh (finished within 6 hours, not in the future) and for this draft and article (checkIngest), before any upload.
 *  6. Media: each image must be marked checked for secrets by the operator, must not look like a whole-desktop
 *     screenshot, must decode, and is watermarked with the exact MOKS-Labs mark (lab-brand deriveStill, which verifies
 *     the mark landed). Only the watermarked copy is stored, in the capture folder (seo/captures). With branding paused
 *     or its text not "MOKS-Labs", nothing is stored ("watermark unavailable").
 *  7. The envelope (v3, kind "gui", target worker-4-desktop, mode desktop, source desktop, attestation operator) is
 *     sealed by this site for the key that submitted it, checked again with checkIngest (media rows by checksum), and
 *     stored countersigned.
 *
 * What it is not: desktop evidence is operator-attested. No Lab Manager signed it, so it is never described as a
 * sandboxed run, and a reader's check (checkSignedEvidence) accepts it only where the caller passes the draft's current
 * revision and it matches. Public pages pass none today, so desktop evidence shows on the draft's review page and the
 * Lab page only; nothing is written into the draft, its verification records or the published article.
 *
 * Rollback: revoke the key (Admin → API keys), or LAB_EVIDENCE_INGEST=off (503, nothing stored). Stored rows and
 * captures are kept; clean-up is in docs/seo/decisions/D-452.
 */

export const SUBMIT_SCOPE = "lab:evidence-submit";
/** How long accepted desktop evidence stays valid after its run finished. */
export const DESKTOP_EVIDENCE_DAYS = 30;
const OPEN_STATUSES = ["generating", "ready_for_review", "generation_failed", "scheduled"];
const MAX_OUTPUT = 20_000;
/** GNOME's and other desktops' default names for a whole-screen or window capture. */
const PERSONAL_CAPTURE = /^(screenshot|screen ?shot|screencast|bildschirmfoto|capture d.écran)\b/i;

const iso = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "a date and time");
export const submitInput = z
  .object({
    draftId: z.string().uuid(),
    revision: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    run: z
      .object({
        id: z.string().uuid(),
        title: z.string().trim().min(3).max(200),
        startedAt: iso,
        finishedAt: iso,
        os: z.string().trim().min(1).max(60).default("linux"),
        arch: z.string().trim().max(20).nullable().default(null),
        tools: z.record(z.string().regex(/^[\w.+-]{1,40}$/), z.string().max(80)).default({}),
      })
      .strict(),
    items: z
      .array(
        z
          .object({
            command: z.string().min(1).max(2000),
            output: z.string().max(MAX_OUTPUT),
            exitCode: z.number().int().min(0).max(255).nullable(),
            timedOut: z.boolean().default(false),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    media: z
      .array(
        z
          .object({
            filename: z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9._ -]+$/),
            alt: z.string().trim().min(3).max(300),
            mimeType: z.enum(["image/png", "image/gif"]),
            data: z.string().min(1).max(11_000_000),
            checked: z.boolean(),
          })
          .strict(),
      )
      .max(4)
      .default([]),
  })
  .strict();
export type SubmitInput = z.infer<typeof submitInput>;

export type SubmitResult =
  | { ok: true; evidenceId: string; replay: boolean; revision: string; media: { mediaId: string; src: string; sha256: string }[] }
  | { ok: false; reason: IngestRejection; evidenceId?: string; detail?: string };

export type Watermarked = { bytes: Buffer; sha256: string; contentType: "image/png" | "image/gif" };
export type DesktopDeps = {
  db?: Db;
  now?: Date;
  env?: Record<string, string | undefined>;
  /** The watermark step; the default is watermarkWith the active brand. */
  watermark?: (bytes: Buffer) => Promise<Watermarked>;
  /** The upload; the default is media storeUpload into the capture folder. */
  upload?: (file: { name: string; bytes: Buffer }, alt: string, userId: string) => Promise<{ ok: true; id: string; src: string } | { ok: false; error: string }>;
};

/** Thrown for a body that is not a submission at all (400), so nothing is stored. */
export class DesktopEvidenceInvalid extends Error {
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export class WatermarkUnavailable extends Error {}
export class MediaUnreadable extends Error {}

/**
 * The exact MOKS-Labs mark on one image, verified by lab-brand (deriveStill checks the mark landed). Refuses with
 * WatermarkUnavailable while branding is paused or its text is not "MOKS-Labs", or when the mark doesn't land; with
 * MediaUnreadable when the bytes are not an image it can read.
 */
export async function watermarkWith(settings: BrandSettings, bytes: Buffer): Promise<Watermarked> {
  if (!settings.enabled || !settings.apply.image || settings.text !== DEFAULT_BRAND.text) throw new WatermarkUnavailable("The MOKS-Labs mark is paused or its text was changed, so nothing was stored.");
  try {
    const d = await deriveStill(bytes, settings, { variant: "article" });
    return { bytes: d.bytes, sha256: d.sha256, contentType: d.contentType };
  } catch (e) {
    if (e instanceof BrandError && e.code !== "unreadable") throw new WatermarkUnavailable(e.message);
    throw new MediaUnreadable(e instanceof Error ? e.message : "unreadable");
  }
}

async function defaultWatermark(bytes: Buffer): Promise<Watermarked> {
  const { activeBrand } = await import("@/lib/lab-brand/service");
  return watermarkWith((await activeBrand()).settings, bytes);
}

async function defaultUpload(file: { name: string; bytes: Buffer }, alt: string, userId: string) {
  const { storeUpload } = await import("@/lib/media");
  const r = await storeUpload(file, alt, userId, "seo/captures");
  return r.ok ? { ok: true as const, id: r.id, src: r.src } : { ok: false as const, error: r.error };
}

const stamp = (v: string) => new Date(v).toISOString();
/** The digest of what was asked, so a retry of the same request is recognised before anything is uploaded again. */
export const requestSha256 = (input: SubmitInput) => sha256Hex(canonicalJson(input));

type Draft = { id: string; article_id: string | null; status: string; document: unknown; title: string | null };

async function draftRow(db: Db, draftId: string): Promise<Draft | undefined> {
  return rowsOf<Draft>(
    await db.execute(sql`select d.id::text as id, d.article_id::text as article_id, d.status, d.document, p.title
      from seo_drafts d left join post p on p.id = d.article_id where d.id::text = ${draftId} limit 1`),
  )[0];
}

/** What GET /api/v1/lab/evidence/drafts/{id} answers: enough to bind a run, nothing of the draft's text. */
export async function desktopDraftTicket(draftId: string, deps: { db?: Db } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(draftId)) return null;
  const db = deps.db ?? (await getDb());
  const d = await draftRow(db, draftId);
  if (!d) return null;
  return { draftId: d.id, articleId: d.article_id, title: d.title, status: d.status, open: OPEN_STATUSES.includes(d.status), revision: currentRevision(d.document) };
}

/** The v3 envelope for a desktop run (without media while checking, with it once uploaded), sealed for the key. */
export function desktopEnvelope(input: SubmitInput, ctx: { articleId: string | null; keyLabel: string; media: EvidenceMedia[]; sealKey: Buffer }): Envelope {
  const finished = stamp(input.run.finishedAt);
  const started = stamp(input.run.startedAt);
  const uid = `desktop:${input.run.id}`;
  const body = {
    v: EVIDENCE_VERSION,
    record_schema: 2,
    kid: { scheme: "desktop-intake-hmac-sha256", target: DESKTOP_TARGET, job_uid: uid, attempt: 1 },
    subject: { article_id: ctx.articleId, revision_id: input.draftId },
    target: DESKTOP_TARGET,
    mode: DESKTOP_MODE,
    kind: "gui" as const,
    job: { name: "desktop-run", uid, attempt: 1, node: null },
    image_digest: null,
    recipe_digest: null,
    os: input.run.os,
    arch: input.run.arch,
    emulated: false,
    emulators: [] as string[],
    runtime_class: null,
    api_token: null,
    tools: input.run.tools,
    times: { created_at: started, finished_at: finished, duration_ms: Math.max(0, Date.parse(finished) - Date.parse(started)), signed_at: finished, expires_at: new Date(Date.parse(finished) + DESKTOP_EVIDENCE_DAYS * 86_400_000).toISOString() },
    items: input.items.map((i) => ({
      block: null,
      command_sha256: commandSha256(i.command),
      exit_code: i.exitCode,
      timed_out: i.timedOut,
      output_sha256: sha256Hex(i.output),
      output_chars: i.output.length,
      // Shown to the reviewer on the draft's review page; checked for credentials before anything is stored.
      command: i.command,
      output: i.output,
    })),
    media: ctx.media,
    cleanup: { job_deleted: null },
    source: DESKTOP_SOURCE,
    attestation: "operator",
    revision: { draft_id: input.draftId, sha256: input.revision },
    run: { id: input.run.id, title: input.run.title },
    request_sha256: requestSha256(input),
    submitted_by: ctx.keyLabel,
  };
  const lab_sig = createHmac("sha256", ctx.sealKey).update(`desktop-intake v1\n${ctx.keyLabel}\n${canonicalJson(body)}`, "utf8").digest("hex");
  return { ...body, lab_sig } as unknown as Envelope;
}

/** The submission. `actor` is the API key's owner (label "api:<prefix>"). */
export async function submitDesktopEvidence(actor: { id: string; label: string }, raw: unknown, deps: DesktopDeps = {}): Promise<SubmitResult> {
  const env = await runtimeEnv(deps.env, { fresh: true });
  if ((env.LAB_EVIDENCE_INGEST ?? "").toLowerCase() === "off") throw new LabEvidenceUnavailable("Lab evidence ingestion is switched off (LAB_EVIDENCE_INGEST=off).");
  const parsed = submitInput.safeParse(raw);
  if (!parsed.success) {
    recordLabEvidence("rejected", "malformed");
    throw new DesktopEvidenceInvalid("This is not a desktop evidence submission.", parsed.error.issues.slice(0, 10).map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const input = parsed.data;
  const now = deps.now ?? new Date();
  const db = deps.db ?? (await getDb());
  const key = countersignKey(env);
  // The seal only marks which key submitted it; the countersignature below is what readers check.
  const sealKey = createHash("sha256").update(`desktop-intake:${key?.toString("hex") ?? "none"}`).digest();
  const draft = await draftRow(db, input.draftId);
  const articleId = draft?.article_id ?? null;
  const bare = (media: EvidenceMedia[] = []) => desktopEnvelope(input, { articleId, keyLabel: actor.label, media, sealKey });

  const reject = async (reason: IngestRejection, detail?: string, envelope = bare(), refs: { sha256: string; mediaId: string }[] = []): Promise<SubmitResult> => {
    recordLabEvidence("rejected", reason);
    // A refused submission keeps hashes only: no command or output text (it may be what was refused).
    const kept = { ...envelope, items: envelope.items.map(({ block, command_sha256, exit_code, timed_out, output_sha256, output_chars }) => ({ block, command_sha256, exit_code, timed_out, output_sha256, output_chars })) } as Envelope;
    const id = await storeEvidenceRow(db, kept, kept, "rejected", reason, refs, null, now);
    return { ok: false, reason, evidenceId: id, ...(detail ? { detail } : {}) };
  };

  const secrets = findSecrets({ title: input.run.title, items: input.items.map((i) => ({ command: i.command, output: i.output })), media: input.media.map((m) => ({ alt: m.alt })) });
  if (secrets.length) return reject("sensitive content", `Looks like a credential: ${[...new Set(secrets.map((s) => s.pattern))].join(", ")} (${secrets[0]!.path}). Nothing was stored but hashes.`);
  if (!key) return reject("no countersign key");
  if (!draft) return reject("draft not found");
  if (!OPEN_STATUSES.includes(draft.status)) return reject("draft not open", `The draft is ${draft.status.replace(/_/g, " ")}.`);
  const revisionNow = currentRevision(draft.document);
  if (revisionNow !== input.revision) return reject("revision changed", `The run names ${input.revision.slice(0, 19)}; the draft is now ${revisionNow ? revisionNow.slice(0, 19) : "without a body"}.`);

  const uid = `desktop:${input.run.id}`;
  const prior = rowsOf<{ id: string; request_sha256: string | null; media: unknown }>(
    await db.execute(sql`select id::text as id, envelope ->> 'request_sha256' as request_sha256, media from lab_signed_evidence where job_uid = ${uid} and attempt = 1 and status = 'accepted' limit 1`),
  )[0];
  if (prior) {
    if (prior.request_sha256 === requestSha256(input)) {
      const refs = (Array.isArray(prior.media) ? prior.media : typeof prior.media === "string" ? (JSON.parse(prior.media) as unknown[]) : []) as { sha256: string; mediaId: string }[];
      return { ok: true, evidenceId: prior.id, replay: true, revision: input.revision, media: refs.map((r) => ({ mediaId: r.mediaId, src: "", sha256: r.sha256 })) };
    }
    return reject("replayed");
  }
  const early = checkIngest(bare(), { draftId: input.draftId, draftArticleId: articleId, now, media: new Map() });
  if (early) return reject(early);

  // Media: checked by the operator, not a whole-desktop capture, readable, watermarked; only the marked copy is kept.
  const media: EvidenceMedia[] = [];
  const refs: { sha256: string; mediaId: string; src: string }[] = [];
  for (const m of input.media) {
    if (!m.checked) return reject("media not checked", `${m.filename} was not marked as checked for secrets.`);
    if (PERSONAL_CAPTURE.test(m.filename)) return reject("media not checked", `${m.filename} looks like a whole-desktop screenshot; capture the experiment's window or terminal only.`);
  }
  for (const m of input.media) {
    const bytes = Buffer.from(m.data, "base64");
    if (!bytes.length) return reject("media unreadable", `${m.filename} is empty.`);
    let marked: Watermarked;
    try {
      marked = await (deps.watermark ?? defaultWatermark)(bytes);
    } catch (e) {
      if (e instanceof WatermarkUnavailable) return reject("watermark unavailable", e.message);
      return reject("media unreadable", `${m.filename} could not be read as an image.`);
    }
    const up = await (deps.upload ?? defaultUpload)({ name: `lab-desktop-${m.filename.replace(/\s+/g, "-")}`.slice(0, 120), bytes: marked.bytes }, m.alt, actor.id);
    if (!up.ok) return reject("media unreadable", up.error);
    await db.execute(sql`update media set description = ${`Lab desktop capture for draft ${input.draftId}, run ${input.run.id}. Watermarked MOKS-Labs.`}, title = ${m.alt.slice(0, 120)} where id = ${up.id}::uuid`);
    media.push({ sha256: marked.sha256, mime: marked.contentType, bytes: marked.bytes.length, redaction: "checked" });
    refs.push({ sha256: marked.sha256, mediaId: up.id, src: up.src });
  }

  const envelope = bare(media);
  if (!parseEnvelope(envelope)) return reject("malformed", undefined, envelope);
  const rows = new Map<string, { checksum: string | null; status: string; context: string }>();
  for (const r of refs) {
    const row = rowsOf<{ checksum_sha256: string | null; status: string; context: string }>(await db.execute(sql`select checksum_sha256, status, context from media where id = ${r.mediaId}::uuid limit 1`))[0];
    if (row) rows.set(row.checksum_sha256 ?? "", { checksum: row.checksum_sha256, status: row.status, context: row.context });
  }
  const own = checkIngest(envelope, { draftId: input.draftId, draftArticleId: articleId, now, media: rows });
  const stored = refs.map(({ sha256, mediaId }) => ({ sha256, mediaId }));
  if (own) return reject(own, undefined, envelope, stored);
  try {
    const id = await storeEvidenceRow(db, envelope, envelope, "accepted", null, stored, key, now);
    recordLabEvidence("accepted", "");
    return { ok: true, evidenceId: id, replay: false, revision: input.revision, media: refs };
  } catch {
    // Two submissions of one run at once: the unique index let one in.
    return reject("replayed", undefined, envelope, stored);
  }
}

/** One desktop run as the draft's review page shows it. */
export type DesktopEvidenceView = {
  id: string;
  status: "current" | "stale" | "rejected" | "invalidated" | "integrity";
  reason: string | null;
  title: string;
  runId: string;
  revision: string | null;
  finishedAt: string | null;
  expiresAt: string | null;
  createdAt: string | null;
  items: { command: string; output: string; exitCode: number | null; timedOut: boolean }[];
  media: { mediaId: string; sha256: string; src: string | null; alt: string }[];
};

const isoOf = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? new Date(v).toISOString() : null);

/** Desktop evidence submitted for a draft, newest first, each judged against the draft's revision now. */
export async function desktopEvidenceForDraft(draftId: string, deps: { db?: Db; now?: Date; env?: Record<string, string | undefined> } = {}): Promise<{ currentRevision: string | null; runs: DesktopEvidenceView[] }> {
  const db = deps.db ?? (await getDb());
  const now = deps.now ?? new Date();
  const d = await draftRow(db, draftId);
  const revisionNow = d ? currentRevision(d.document) : null;
  const key = countersignKey(deps.env ?? process.env);
  const rows = rowsOf<{ id: string; status: string; reason: string | null; envelope: unknown; envelope_sha256: string; media: unknown; cms_sig: string | null; article_id: string | null; revision_id: string | null; countersigned_at: unknown; created_at: unknown; invalidated: boolean }>(
    await db.execute(sql`select id::text as id, status, reason, envelope, envelope_sha256, media, cms_sig, article_id, revision_id, countersigned_at, created_at,
        ((to_jsonb(lab_signed_evidence) ->> 'invalidated_at') is not null) as invalidated
      from lab_signed_evidence where revision_id = ${draftId} and target = ${DESKTOP_TARGET} order by created_at desc limit 20`),
  );
  const runs = rows.map((r): DesktopEvidenceView => {
    const envelope = (typeof r.envelope === "string" ? JSON.parse(r.envelope) : r.envelope) as Record<string, unknown>;
    const env = envelope as unknown as Envelope & { run?: { id?: string; title?: string } };
    const revision = desktopRevisionOf(envelope);
    let status: DesktopEvidenceView["status"];
    if (r.status !== "accepted") status = "rejected";
    else if (r.invalidated) status = "invalidated";
    else {
      const at = isoOf(r.countersigned_at);
      const intact = !!at && envelopeSha256(envelope) === r.envelope_sha256 && countersignatureValid(key, { id: r.id, envelope_sha256: r.envelope_sha256, article_id: r.article_id, revision_id: r.revision_id, countersigned_at: at }, r.cms_sig);
      if (!intact) status = "integrity";
      else status = revision && revision === revisionNow && Date.parse(env.times?.expires_at ?? "") > now.getTime() ? "current" : "stale";
    }
    const media = (Array.isArray(r.media) ? r.media : typeof r.media === "string" ? (JSON.parse(r.media) as unknown[]) : []) as { sha256: string; mediaId: string }[];
    return {
      id: r.id,
      status,
      reason: r.reason,
      title: typeof env.run?.title === "string" ? env.run.title : "Desktop run",
      runId: typeof env.run?.id === "string" ? env.run.id : "",
      revision,
      finishedAt: env.times?.finished_at ?? null,
      expiresAt: env.times?.expires_at ?? null,
      createdAt: isoOf(r.created_at),
      items: (Array.isArray(env.items) ? env.items : []).map((i) => {
        const it = i as unknown as Record<string, unknown>;
        return { command: typeof it.command === "string" ? it.command : "", output: typeof it.output === "string" ? it.output : "", exitCode: typeof it.exit_code === "number" ? it.exit_code : null, timedOut: it.timed_out === true };
      }),
      media: media.map((m) => ({ mediaId: m.mediaId, sha256: m.sha256, src: null, alt: "" })),
    };
  });
  const ids = [...new Set(runs.flatMap((r) => r.media.map((m) => m.mediaId)).filter((i) => /^[0-9a-f-]{36}$/i.test(i)))];
  if (ids.length) {
    const { mediaSrc } = await import("@/lib/media");
    const found = rowsOf<{ id: string; filename: string; alt: string; checksum_sha256: string | null }>(
      await db.execute(sql`select id::text as id, filename, alt, checksum_sha256 from media where id::text in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`),
    );
    const byId = new Map(found.map((f) => [f.id, f]));
    for (const r of runs)
      for (const m of r.media) {
        const f = byId.get(m.mediaId);
        // Shown only while the stored file still has the checksum the evidence names.
        if (f && f.checksum_sha256 === m.sha256) Object.assign(m, { src: mediaSrc(f), alt: f.alt });
      }
  }
  return { currentRevision: revisionNow, runs };
}
