import { randomUUID } from "node:crypto";
import { ZipWriter } from "@zip.js/zip.js";
import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import type { ContentExportProgress } from "@/db/schema";
import { audit } from "../audit";
import { multipartSink } from "../backup/archive";
import { mediaStore } from "../backup/store";
import { log } from "../log";
import type { Actor } from "../posts";
import { PostError } from "../posts";
import { presignGet, storageReady, TMP_ROOT } from "../storage";
import { withSpan } from "../trace";
import { buildExport, ExportCancelled, writeExport, type ExportProgress } from "./export";
import { exportOptions, type ExportCounts } from "./format";

/**
 * Content exports that include media files (D-138): too large and too slow for a request, so a background job of the
 * Postgres job queue (kind content_export, its own worker loop in lib/scheduler.ts) writes the zip straight to the media
 * bucket as a multipart upload, under jithendar/www/tmp/exports/<random>/ (never in a backup; the bucket's lifecycle
 * rule for tmp/ deletes it after a day as a backstop). Progress and the outcome live in `content_export`; the page asks
 * for them every few seconds. A finished archive is downloaded through a presigned link that works for
 * DOWNLOAD_LINK_SECONDS and is issued anew on each Download (and audited); the archive itself is deleted
 * ARCHIVE_KEEP_MS after it was made. One such export at a time across all replicas (one dedupe key).
 */

export const EXPORT_JOB = "content_export";
const DEDUPE = "content-export";
export const EXPORT_PREFIX = `${TMP_ROOT}/exports`;
/** Technical expiry of a download link: 15 minutes from the click that issued it. */
export const DOWNLOAD_LINK_SECONDS = 15 * 60;
/** Technical expiry of the archive: a day after it was made, the same as the bucket's lifecycle rule for tmp/. */
export const ARCHIVE_KEEP_MS = 24 * 3_600_000;
/** A pod that stopped mid-export: the job is taken over once and the export starts again. */
const MAX_ATTEMPTS = 2;

export type ContentExportRun = typeof schema.contentExport.$inferSelect;

/** What the admin page and its progress panel show (no object key: it is the archive's address in the bucket). */
export type ContentExportView = {
  id: string;
  status: ContentExportRun["status"];
  progress: ContentExportProgress;
  filename: string | null;
  sizeBytes: number | null;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string | null;
  error: string | null;
  cancelRequested: boolean;
  requestedBy: string;
  counts: Partial<ExportCounts> | null;
  warnings: string[];
  /** Finished and not expired: a Download link can be issued. */
  downloadable: boolean;
};

export function exportView(r: ContentExportRun, now = new Date()): ContentExportView {
  const detail = (r.detail ?? {}) as { counts?: Partial<ExportCounts>; warnings?: string[] };
  return {
    id: r.id,
    status: r.status,
    progress: r.progress ?? {},
    filename: r.filename,
    sizeBytes: r.sizeBytes,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    error: r.error,
    cancelRequested: r.cancelRequested,
    requestedBy: r.requestedBy,
    counts: detail.counts ?? null,
    warnings: detail.warnings ?? [],
    downloadable: r.status === "completed" && Boolean(r.objectKey) && Boolean(r.expiresAt && r.expiresAt > now),
  };
}

function admin(actor: Actor) {
  if (actor.role !== "admin") throw new PostError("Only admins can export content.", 403);
}

/** Media files can be included only when media storage is set up (the files and the archive live there). */
export async function mediaExportAvailable(): Promise<boolean> {
  return storageReady().catch(() => false);
}

export const MEDIA_UNAVAILABLE = "Media files can be included only when media storage (Cloudflare R2 or Amazon S3) is set up, in Settings → Integrations → Cloudflare R2 / Amazon S3.";

export async function requestExport(actor: Actor, raw: unknown): Promise<ContentExportRun> {
  admin(actor);
  const parsed = exportOptions.safeParse(raw);
  if (!parsed.success) throw new PostError("The export options are not valid.", 400, parsed.error.issues.map((i) => i.message));
  const options = { ...parsed.data, includeMedia: true };
  if (!(await mediaExportAvailable())) throw new PostError(MEDIA_UNAVAILABLE, 409);
  const db = await getDb();
  let run: ContentExportRun | null = null;
  try {
    run = await db.transaction(async (tx) => {
      const [row] = await tx.insert(schema.contentExport).values({ options, requestedById: actor.id, requestedBy: actor.label }).returning();
      const job = rowsOf(
        await tx.execute(sql`insert into job (kind, dedupe_key, payload, run_at, max_attempts) values (${EXPORT_JOB}, ${DEDUPE}, ${JSON.stringify({ exportId: row!.id })}::jsonb, now(), ${MAX_ATTEMPTS}) on conflict do nothing returning id`),
      );
      // Another export holds the queue: roll back this one's row too.
      if (!job.length) throw new ExportBusy();
      return row!;
    });
  } catch (error) {
    if (error instanceof ExportBusy) throw new PostError("Another export with media files is being made. Try again when it has finished.", 409);
    throw error;
  }
  await audit(actor, "content.export.request", run.id, { ...options });
  log.info("content export requested", { operation: "content_export", exportId: run.id });
  return run;
}

class ExportBusy extends Error {}

/** Cancel a waiting export at once, or ask a running one to stop at its next file. */
export async function cancelExport(actor: Actor, id: string): Promise<"cancelled" | "requested"> {
  admin(actor);
  const run = await exportRun(id);
  if (!run || !["pending", "running"].includes(run.status)) throw new PostError("That export is not waiting or running.", 404);
  const db = await getDb();
  const removed = rowsOf(await db.execute(sql`delete from job where kind = ${EXPORT_JOB} and status = 'queued' and payload->>'exportId' = ${id} returning id`));
  if (removed.length && run.status === "pending") {
    await db.update(schema.contentExport).set({ status: "cancelled", error: `Cancelled by ${actor.label} before it started.`, finishedAt: new Date() }).where(eq(schema.contentExport.id, id));
    await audit(actor, "content.export.cancel", id, {});
    return "cancelled";
  }
  await db.update(schema.contentExport).set({ cancelRequested: true }).where(eq(schema.contentExport.id, id));
  await audit(actor, "content.export.cancel", id, { running: true });
  return "requested";
}

export async function exportRun(id: string): Promise<ContentExportRun | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const db = await getDb();
  const [r] = await db.select().from(schema.contentExport).where(eq(schema.contentExport.id, id));
  return r ?? null;
}

export async function recentExports(limit = 10): Promise<ContentExportRun[]> {
  const db = await getDb();
  return db.select().from(schema.contentExport).orderBy(desc(schema.contentExport.createdAt)).limit(limit);
}

/** The export waiting or running now, if any (a row whose job is gone, e.g. after a restore, does not count). */
export async function activeExport(): Promise<ContentExportRun | null> {
  const db = await getDb();
  const [r] = await db
    .select()
    .from(schema.contentExport)
    .where(and(inArray(schema.contentExport.status, ["pending", "running"]), sql`exists (select 1 from job where job.kind = ${EXPORT_JOB} and job.status in ('queued', 'running') and job.payload->>'exportId' = ${schema.contentExport.id}::text)`))
    .orderBy(desc(schema.contentExport.createdAt))
    .limit(1);
  return r ?? null;
}

/**
 * A new presigned link to a finished export (DOWNLOAD_LINK_SECONDS), audited. Refused once the archive has expired:
 * it is deleted then, and a link to it would only fail.
 */
export async function exportDownloadUrl(actor: Actor, id: string, now = new Date()): Promise<string> {
  admin(actor);
  const run = await exportRun(id);
  if (!run || run.status === "expired" || (run.status === "completed" && run.expiresAt && run.expiresAt <= now)) throw new PostError("That export has expired and was deleted. Make a new one.", 410);
  if (run.status !== "completed" || !run.objectKey) throw new PostError("That export is not ready.", 404);
  const url = await presignGet(run.objectKey, run.filename ?? "content-export.zip", DOWNLOAD_LINK_SECONDS, "attachment");
  await audit(actor, "content.export.download", id, { filename: run.filename, sizeBytes: run.sizeBytes, linkSeconds: DOWNLOAD_LINK_SECONDS });
  return url;
}

// --- The job ---------------------------------------------------------------------------------------------------

/** Progress for the page at most once a second, never awaited (a slow write never holds the export back). */
function progressWriter(id: string) {
  let last = 0;
  let timer: NodeJS.Timeout | null = null;
  let latest: ExportProgress = { phase: "preparing", message: "" };
  const write = () => {
    timer = null;
    last = Date.now();
    const p = { ...latest, at: new Date().toISOString() };
    void getDb()
      .then((db) => db.update(schema.contentExport).set({ progress: p }).where(and(eq(schema.contentExport.id, id), eq(schema.contentExport.status, "running"))))
      .catch(() => undefined);
  };
  return {
    update(p: ExportProgress) {
      latest = p;
      if (Date.now() - last >= 1000) write();
      else timer ??= setTimeout(write, 1000);
    },
    stop() {
      if (timer) clearTimeout(timer);
    },
  };
}

/** Whether an admin asked to stop, read at most every 3 seconds. */
function cancelCheck(id: string) {
  let at = 0;
  let requested = false;
  return async () => {
    if (requested || Date.now() - at < 3000) return requested;
    at = Date.now();
    const db = await getDb();
    const [r] = await db.select({ c: schema.contentExport.cancelRequested }).from(schema.contentExport).where(eq(schema.contentExport.id, id));
    requested = Boolean(r?.c);
    return requested;
  };
}

async function finish(id: string, values: Partial<typeof schema.contentExport.$inferInsert>) {
  const db = await getDb();
  await db.update(schema.contentExport).set({ finishedAt: new Date(), ...values }).where(eq(schema.contentExport.id, id));
}

const safeMessage = (e: unknown) => (e instanceof PostError || e instanceof ExportCancelled ? e.message : `Unexpected error: ${String((e as Error)?.message ?? e).slice(0, 300)}`);

/** Job handler for kind "content_export": one export, by its content_export row. */
export async function contentExportJobHandler(payload: Record<string, unknown>): Promise<void> {
  const id = String(payload.exportId ?? "");
  const run = await exportRun(id);
  if (!run || !["pending", "running"].includes(run.status)) return;
  if (run.cancelRequested) {
    await finish(id, { status: "cancelled", error: run.status === "running" ? "Stopped by an admin." : "Cancelled before it started." });
    return;
  }
  // Started before and cut off every time (its pod stopped): give up rather than start it again and again.
  if (run.status === "running" && run.attempts >= MAX_ATTEMPTS) {
    await finish(id, { status: "failed", error: `Interrupted ${run.attempts} times (the pod making it stopped). Start a new export.` });
    return;
  }
  const db = await getDb();
  await db
    .update(schema.contentExport)
    .set({ status: "running", attempts: run.attempts + 1, startedAt: new Date(), error: run.status === "running" ? "The previous attempt was interrupted (its pod stopped); starting again." : null })
    .where(eq(schema.contentExport.id, id));
  const progress = progressWriter(id);
  try {
    await withSpan("content export", { "content_export.id": id }, () => buildArchive(run, progress.update, cancelCheck(id)));
  } catch (error) {
    if (error instanceof ExportCancelled) {
      await finish(id, { status: "cancelled", error: error.message });
      return;
    }
    await finish(id, { status: "failed", error: safeMessage(error) });
    log.error("content export failed", { operation: "content_export", exportId: id, err: error });
  } finally {
    progress.stop();
  }
}

async function buildArchive(run: ContentExportRun, progress: (p: ExportProgress) => void, cancelled: () => Promise<boolean>) {
  const options = exportOptions.parse(run.options);
  progress({ phase: "preparing", message: "Reading posts, pages and media from the database" });
  const built = await buildExport(options);
  const store = await mediaStore();
  // A random folder per archive: the key is never derived from anything an admin sees (the export's id is in links).
  const key = `${EXPORT_PREFIX}/${randomUUID()}/${built.name}`;
  const db = await getDb();
  await db.update(schema.contentExport).set({ objectKey: key, filename: built.name }).where(eq(schema.contentExport.id, run.id));
  const sink = multipartSink(await store.multipart(key, "application/zip"));
  let result: Awaited<ReturnType<typeof writeExport>>;
  try {
    const zip = new ZipWriter(sink.writable, { keepOrder: true });
    result = await writeExport(zip, built, { media: store, progress, cancelled });
    await zip.close();
  } catch (error) {
    await sink.abort();
    throw error;
  }
  const { size } = sink.result();
  // One clock reading for both: finish() reading its own let the kept day come out a millisecond short.
  const finishedAt = new Date();
  await finish(run.id, {
    status: "completed",
    sizeBytes: size,
    error: null,
    finishedAt,
    expiresAt: new Date(finishedAt.getTime() + ARCHIVE_KEEP_MS),
    progress: { phase: "done", message: "Ready to download", done: 1, total: 1, at: finishedAt.toISOString() },
    detail: { counts: result.manifest.counts, warnings: result.warnings.slice(0, 50), warningCount: result.warnings.length },
  });
  log.info("content export finished", { operation: "content_export", exportId: run.id, sizeBytes: size, ...result.manifest.counts });
}

/** Delete the archives of exports that have expired; their rows stay (status expired) for the page's history. */
export async function cleanupExports(now = new Date()): Promise<number> {
  const db = await getDb();
  const due = await db.select().from(schema.contentExport).where(and(eq(schema.contentExport.status, "completed"), lte(schema.contentExport.expiresAt, now)));
  if (!due.length) return 0;
  const store = await mediaStore();
  let n = 0;
  for (const r of due) {
    if (r.objectKey) await store.remove(r.objectKey);
    await db.update(schema.contentExport).set({ status: "expired" }).where(and(eq(schema.contentExport.id, r.id), eq(schema.contentExport.status, "completed")));
    n++;
  }
  log.info("expired content exports deleted", { operation: "content_export_cleanup", count: n });
  return n;
}

/** One tick of the export loop (lib/scheduler.ts): expired archives, then at most one export job. */
export async function contentExportTick(now = new Date()) {
  try {
    await cleanupExports(now);
  } catch (error) {
    log.warn("content export clean-up failed", { operation: "content_export_cleanup", err: error });
  }
  // D-171: while the SEO agent is on, exports run in content_export_flow (the worker tick starts it), not here.
  const { queueOnCrewai } = await import("../queue-flows");
  if (await queueOnCrewai().catch(() => false)) return;
  const { runDueJobs } = await import("../jobs");
  await runDueJobs({ [EXPORT_JOB]: contentExportJobHandler }, now, 1, { kinds: [EXPORT_JOB] });
}
