import { runtimeEnv } from "@/lib/runtime-env";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import { SeoApiError } from "@/lib/seo-intel/http";
import type { Actor } from "@/lib/lab-cloud/cloud-audit";
import { rawRecord, type RawRecord, type Summary } from "../benchmark/analysis";
import { experimentSource } from "../generator/stage";
import type { ExperimentSpec } from "../spec";
import { activeBrand, derivativeKey, MOTION_KINDS } from "@/lib/lab-brand/service";
import { markLabel } from "@/lib/lab-brand/mark";
import type { BrandSettings } from "@/lib/lab-brand/settings";
import type { Variant } from "@/lib/lab-brand/derive";
import { buildBundle, PUBLISH_VERSION, type BundleFinding, type EvidenceLink, type RunVerification, type TeardownReport } from "./bundle";
import { evidenceReportHtml, type ReportItem } from "./report";
import { gitConfig, githubPublisher, PublishError, type GitPublisher, type PrRef } from "./git";

/**
 * Publishing an experiment's reproducible code (KAN-216, Phase 37, D-421). The flow is: prepare (build and check the
 * bundle from a verified run and its valid summary; nothing leaves the CMS), approve (the owner approves that exact
 * digest), submit (confirm the repository and access, push one commit to the experiment's review branch, open or reuse
 * its pull request), record pull request events (idempotent by delivery; a merge fixes the immutable merge commit) and
 * link the merged commit to an article revision. Submitting never reruns infrastructure: it reads stored data only.
 *
 * Rollback switch: LAB_PUBLISH=off pauses every submission; prepared bundles stay here for a later retry, and what is
 * already in Git, and the experiment's cleanup, are left as they are.
 */

/** Reads a stored object whole (null when missing), refusing anything over `maxBytes`. */
export type ReadObject = (key: string, maxBytes: number) => Promise<Buffer | null>;
export type PublishDeps = {
  env?: Record<string, string | undefined>;
  now?: Date;
  git?: GitPublisher;
  read?: ReadObject;
  /** The active branding to check copies against (defaults to the stored active settings). */
  brand?: { version: number; digest: string; settings?: BrandSettings };
  publicUrl?: (key: string) => Promise<string | null>;
  notify?: (subject: string, text: string) => Promise<boolean>;
};

export const prepareInput = z.object({ runId: z.string().uuid(), summaryId: z.string().uuid() }).strict();
export const approveInput = z.object({ publicationId: z.string().uuid(), digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export const submitInput = z.object({ publicationId: z.string().uuid() }).strict();
export const eventInput = z
  .object({
    deliveryId: z.string().trim().min(3).max(120),
    prNumber: z.number().int().positive(),
    action: z.enum(["opened", "synchronize", "closed", "reopened"]),
    merged: z.boolean().default(false),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
    mergeSha: z.string().regex(/^[0-9a-f]{40}$/).nullish(),
  })
  .strict();
export const syncInput = submitInput;
export const linkInput = z.object({ publicationId: z.string().uuid(), postId: z.string().uuid(), revisionId: z.string().uuid() }).strict();

type Row = typeof schema.labPublication.$inferSelect;
export type PublicationView = Omit<Row, "files"> & { fileList: { path: string; bytes: number; sha256: string }[]; regenerate: Regenerate[] };
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const view = (r: Row): PublicationView => {
  const { files, ...rest } = r;
  return { ...rest, fileList: files.map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.content), sha256: sha(f.content) })), regenerate: regenerateList(r.findings) };
};
const who = (a: Actor) => a.label;
export const branchFor = (experimentId: string) => `lab/${experimentId}`;
export const directoryFor = (experimentId: string) => `experiments/${experimentId}`;

function assertNotPaused(env: Record<string, string | undefined>) {
  if (gitConfig(env).paused) throw new SeoApiError("Publication of experiment code is paused (LAB_PUBLISH=off). Prepared bundles are kept for retry.", 503, "lab_publish_off");
}

async function defaultRead(key: string, maxBytes: number) {
  const { getObjectBytes } = await import("@/lib/storage");
  return getObjectBytes(key, maxBytes);
}
async function defaultUrl(key: string) {
  const { publicObjectUrl } = await import("@/lib/storage");
  return publicObjectUrl(key);
}

async function rowFor(experimentId: string, id: string): Promise<Row> {
  const db = await getDb();
  const [row] = await db.select().from(schema.labPublication).where(and(eq(schema.labPublication.id, id), eq(schema.labPublication.experimentId, experimentId)));
  if (!row) throw new PostError("No such publication for this experiment.", 404);
  return row;
}

async function update(id: string, set: Partial<typeof schema.labPublication.$inferInsert>, where?: ReturnType<typeof eq>): Promise<Row | null> {
  const db = await getDb();
  const [row] = await db
    .update(schema.labPublication)
    .set(set)
    .where(where ? and(eq(schema.labPublication.id, id), where) : eq(schema.labPublication.id, id))
    .returning();
  return row ?? null;
}

/** What to do about one piece of evidence that blocks an export: brand it again from its private original, or render or capture it again. */
export type Regenerate = { assetId: string; code: string; action: "rebrand" | "render_again" | "approve_again"; detail: string };

/** The evidence findings of a blocked bundle as a list of files to regenerate (D-433). */
export function regenerateList(findings: readonly BundleFinding[]): Regenerate[] {
  return findings
    .filter((f) => f.path.startsWith("evidence:"))
    .map((f) => ({
      assetId: f.path.slice("evidence:".length),
      code: f.code,
      action: f.code === "stale_revision" ? ("render_again" as const) : f.code === "unapproved_evidence" ? ("approve_again" as const) : ("rebrand" as const),
      detail: f.detail,
    }));
}

/** Largest branded copy the export check reads back to hash (the Lab Manager caps a branded clip at 25 MiB). */
const READ_LIMIT = 32 * 1024 * 1024;

/**
 * Approved media of the run, each linked through its published MOKS-Labs branded article copy and checked against its
 * manifest entry before export (KAN-216, D-421, D-433): the copy belongs to the asset's current private original, it is
 * branded with the active settings (else stale: brand it again), a chart was drawn from the summary being published
 * (else stale: render it again), it sits at its own public key, and the bytes in storage hash to the recorded checksum
 * (else missing or tampered: brand it again). Every failure names the asset to regenerate. Private originals are never
 * linked (D-430).
 */
async function evidenceFor(runId: string, summaryId: string, sourceDigest: string, deps: PublishDeps): Promise<{ links: EvidenceLink[]; findings: BundleFinding[] }> {
  const db = await getDb();
  const assets = await db
    .select()
    .from(schema.labMediaAsset)
    .where(eq(schema.labMediaAsset.runId, runId));
  const copies = assets.length
    ? await db
        .select()
        .from(schema.labMediaDerivative)
        .where(and(inArray(schema.labMediaDerivative.assetId, assets.map((a) => a.id)), eq(schema.labMediaDerivative.variant, "article"), eq(schema.labMediaDerivative.status, "published")))
    : [];
  const brand = deps.brand ?? (await activeBrand());
  const read = deps.read ?? defaultRead;
  const url = deps.publicUrl ?? defaultUrl;
  const links: EvidenceLink[] = [];
  const findings: BundleFinding[] = [];
  for (const a of assets.sort((x, y) => (x.id < y.id ? -1 : 1))) {
    const where = `evidence:${a.id}`;
    // A copy still published for an asset that is no longer approved (waiting for review again) is not evidence.
    if (a.status !== "approved") {
      if (copies.some((c) => c.assetId === a.id)) findings.push({ code: "unapproved_evidence", path: where, detail: `The ${a.kind} has a public copy but is not approved: review and approve it again, or retire the copy.` });
      continue;
    }
    if (!a.sha256 || !a.altText || !a.caption) {
      findings.push({ code: "broken_evidence", path: where, detail: "The approved asset has no hash, alt text or caption." });
      continue;
    }
    const chartSummary = /^summary:([0-9a-f-]{36})@/.exec(a.revision)?.[1];
    const madeFrom = typeof a.source.sourceDigest === "string" ? a.source.sourceDigest : null;
    if (chartSummary ? chartSummary !== summaryId : madeFrom !== null && madeFrom !== sourceDigest) {
      findings.push({ code: "stale_revision", path: where, detail: `The ${a.kind} was made from another revision (${a.revision.slice(0, 60)}) than the results being published: render or capture it again.` });
      continue;
    }
    const copy = copies.find((c) => c.assetId === a.id && c.masterSha256 === a.sha256);
    if (!copy || !copy.r2Key || !copy.sha256 || !copy.contentType || copy.r2Key !== a.r2Key) {
      findings.push({ code: "broken_evidence", path: where, detail: `The ${a.kind} has no published MOKS-Labs branded copy: brand it again from its original before exporting.` });
      continue;
    }
    if (copy.brandDigest !== brand.digest) {
      findings.push({ code: "stale_evidence", path: where, detail: `The ${a.kind} carries branding version ${copy.brandVersion}, the active branding is version ${brand.version}: brand it again from its original.` });
      continue;
    }
    if (copy.sha256 === a.sha256 || copy.r2Key !== derivativeKey(a.experimentId, a.id, copy.variant as Variant, copy.sha256, copy.contentType)) {
      findings.push({ code: "private_link", path: where, detail: `The ${a.kind}'s public address is not its branded copy's own: brand it again from its original.` });
      continue;
    }
    const bytes = await read(copy.r2Key, READ_LIMIT).catch(() => null);
    if (!bytes) {
      findings.push({ code: "broken_evidence", path: where, detail: "The branded copy is missing from storage: brand it again from its original." });
      continue;
    }
    if ((copy.bytes !== null && bytes.length !== copy.bytes) || sha(bytes) !== copy.sha256) {
      findings.push({ code: "tampered_evidence", path: where, detail: `Storage holds ${bytes.length} bytes that do not match the branded copy's recorded checksum (${copy.bytes ?? "?"} bytes): brand it again from its original.` });
      continue;
    }
    const link = await url(copy.r2Key).catch(() => null);
    if (!link || !/^https:\/\//.test(link)) {
      findings.push({ code: "broken_evidence", path: where, detail: "The branded copy has no public https address." });
      continue;
    }
    links.push({ assetId: a.id, kind: a.kind, variant: copy.variant, revision: a.revision, sha256: copy.sha256, masterSha256: a.sha256, brandVersion: copy.brandVersion, brandDigest: copy.brandDigest, r2Key: copy.r2Key, url: link, altText: a.altText, caption: a.caption });
  }
  return { links, findings };
}

/**
 * Signed Lab evidence for an experiment run. "Verified by MOKS-Labs" needs a Lab Manager signature and a CMS
 * countersignature (D-408); experiment runs do not carry signed evidence yet, so no bundle or report claims it.
 */
export function runVerification(): RunVerification {
  return { signed: false, note: "This run has no countersigned Lab evidence (D-408), so the bundle carries no verification badge." };
}

function teardownOf(run: typeof schema.labExperimentRun.$inferSelect): TeardownReport {
  const counts = new Map<string, number>();
  for (const e of (run.inventoryAfter ?? []) as { type?: string }[]) counts.set(String(e.type ?? "unknown"), (counts.get(String(e.type ?? "unknown")) ?? 0) + 1);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    runId: run.id,
    phase: run.phase,
    outcome: run.outcome,
    region: run.region,
    sourceDigest: run.sourceDigest,
    appliedAt: iso(run.appliedAt),
    destroyedAt: iso(run.destroyedAt),
    verifiedAt: iso(run.verifiedAt),
    destroyAttempts: run.destroyAttempts,
    remaining: [...counts.entries()].sort().map(([type, count]) => ({ type, count })),
  };
}

export type Prepared = { publication: PublicationView; replay: boolean };

/** Every earlier unmerged bundle of the experiment is superseded by the current one. */
async function supersedeOthers(experimentId: string, currentId: string, now: Date): Promise<void> {
  const db = await getDb();
  await db
    .update(schema.labPublication)
    .set({ status: "superseded", updatedAt: now })
    .where(and(eq(schema.labPublication.experimentId, experimentId), ne(schema.labPublication.id, currentId), inArray(schema.labPublication.status, ["blocked", "ready", "approved", "failed", "submitted"])));
}

/**
 * Build and check the bundle of a verified run. Only a completed, succeeded run whose teardown was verified empty, and
 * a valid summary of that run's raw results, can be published. The generated source must be the source the run used.
 * Same bundle, same row (replay); a new bundle supersedes earlier unmerged ones of the experiment.
 */
export async function preparePublication(actor: Actor, experimentId: string, raw: z.input<typeof prepareInput>, deps: PublishDeps = {}): Promise<Prepared> {
  const input = prepareInput.parse(raw);
  const env = await runtimeEnv(deps.env);
  const now = deps.now ?? new Date();
  const db = await getDb();
  const [exp] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, experimentId));
  if (!exp) throw new PostError("No such experiment.", 404);
  const [run] = await db.select().from(schema.labExperimentRun).where(and(eq(schema.labExperimentRun.id, input.runId), eq(schema.labExperimentRun.experimentId, experimentId)));
  if (!run) throw new PostError("No such run for this experiment.", 404);
  if (run.phase !== "completed" || run.outcome !== "succeeded" || !run.verifiedAt) throw new PostError("Only a completed, succeeded run with verified teardown can be published.", 409);
  if (!Array.isArray(run.inventoryAfter) || run.inventoryAfter.length > 0) throw new PostError("The run's teardown did not verify an empty inventory.", 409);
  const [summaryRow] = await db.select().from(schema.labBenchmarkSummary).where(and(eq(schema.labBenchmarkSummary.id, input.summaryId), eq(schema.labBenchmarkSummary.experimentId, experimentId)));
  if (!summaryRow) throw new PostError("No such summary for this experiment.", 404);
  if (summaryRow.status !== "valid" || summaryRow.invalidatedAt) throw new PostError("Only a valid, current summary can be published.", 409);
  const [rawRow] = await db.select().from(schema.labBenchmarkRaw).where(eq(schema.labBenchmarkRaw.id, summaryRow.rawId));
  if (!rawRow || rawRow.runId !== run.id) throw new PostError("The summary is not of this run's raw results.", 409);
  const source = await experimentSource(experimentId);
  if (source.manifest.sourceDigest !== run.sourceDigest) throw new PostError("The generator now produces different source than the run used: regenerate and rerun before publishing.", 409);
  const [account] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, run.accountId));
  const spec = exp.spec as unknown as ExperimentSpec;
  const evidence = await evidenceFor(run.id, summaryRow.id, run.sourceDigest, deps);
  const records = z.array(rawRecord).parse(rawRow.records) as RawRecord[];
  const bundle = buildBundle(
    {
      spec,
      specDigest: exp.specDigest,
      source: source.files,
      summary: summaryRow.summary as Summary,
      summaryId: summaryRow.id,
      raw: records,
      teardown: teardownOf(run),
      evidence: evidence.links,
      verification: runVerification(),
    },
    { accountRefs: account ? [account.accountRef] : [], stateBuckets: [run.stateBucket], stateKeys: [run.stateKey] },
  );
  const findings = [...bundle.findings, ...evidence.findings];
  const [prior] = await db.select().from(schema.labPublication).where(and(eq(schema.labPublication.experimentId, experimentId), eq(schema.labPublication.bundleDigest, bundle.digest)));
  if (prior) {
    // The bundle is the same but its evidence links are checked again each time: a blocked bundle whose storage was
    // fixed becomes ready, and a ready one whose asset went missing is blocked. A superseded bundle that is prepared
    // again becomes current and supersedes the others. Approved, submitted and merged rows never change here.
    const recheck = prior.status === "blocked" || prior.status === "ready" || prior.status === "superseded";
    const status = findings.length ? "blocked" : "ready";
    if (!recheck || (prior.status === status && JSON.stringify(prior.findings) === JSON.stringify(findings))) return { publication: view(prior), replay: true };
    const [re] = await db
      .update(schema.labPublication)
      .set({ findings, status, updatedAt: now })
      .where(and(eq(schema.labPublication.id, prior.id), inArray(schema.labPublication.status, ["blocked", "ready", "superseded"])))
      .returning();
    if (!re) {
      const [again] = await db.select().from(schema.labPublication).where(eq(schema.labPublication.id, prior.id));
      return { publication: view(again ?? prior), replay: true };
    }
    if (prior.status === "superseded") await supersedeOthers(experimentId, re.id, now);
    await audit(actor, "lab.publication.rechecked", experimentId, { publication: re.id, digest: bundle.digest, from: prior.status, to: status, findings: findings.map((f) => `${f.code}@${f.path}`) }, { severity: findings.length ? "warning" : undefined });
    return { publication: view(re), replay: false };
  }
  const repo = gitConfig(env).repo;
  const [row] = await db
    .insert(schema.labPublication)
    .values({
      experimentId,
      runId: run.id,
      summaryId: summaryRow.id,
      bundleDigest: bundle.digest,
      publishVersion: PUBLISH_VERSION,
      files: bundle.files,
      findings,
      status: findings.length ? "blocked" : "ready",
      repo,
      branch: branchFor(experimentId),
      directory: directoryFor(experimentId),
      createdBy: who(actor),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [again] = await db.select().from(schema.labPublication).where(and(eq(schema.labPublication.experimentId, experimentId), eq(schema.labPublication.bundleDigest, bundle.digest)));
    if (!again) throw new PostError("The bundle could not be stored.", 409);
    return { publication: view(again), replay: true };
  }
  await supersedeOthers(experimentId, row.id, now);
  await audit(actor, findings.length ? "lab.publication.blocked" : "lab.publication.prepared", experimentId, { publication: row.id, digest: bundle.digest, files: bundle.files.length, findings: findings.map((f) => `${f.code}@${f.path}`) }, { severity: findings.length ? "warning" : undefined });
  return { publication: view(row), replay: false };
}

/** The owner approves exactly the bundle they reviewed: the digest they saw must be the stored one. */
export async function approvePublication(actor: Actor, experimentId: string, raw: z.input<typeof approveInput>, deps: PublishDeps = {}): Promise<PublicationView> {
  const input = approveInput.parse(raw);
  const now = deps.now ?? new Date();
  const row = await rowFor(experimentId, input.publicationId);
  if (row.status !== "ready") throw new PostError(row.status === "blocked" ? "The bundle has findings: fix them and prepare it again." : `The publication is ${row.status}, not ready for approval.`, 409);
  if (row.bundleDigest !== input.digest) throw new PostError("The bundle changed since it was reviewed: review the current digest.", 409);
  const updated = await update(row.id, { status: "approved", approvedDigest: row.bundleDigest, approvedBy: who(actor), approvedAt: now, updatedAt: now }, eq(schema.labPublication.status, "ready"));
  if (!updated) throw new PostError("The publication changed while it was being approved.", 409);
  await audit(actor, "lab.publication.approved", experimentId, { publication: row.id, digest: row.bundleDigest }, {});
  return view(updated);
}

export type Submitted = { status: "waiting" | "submitted" | "failed"; publication: PublicationView; alerted: boolean; detail?: string };

/**
 * Submit an approved bundle: confirm the repository exists and the token can push before writing anything, push one
 * commit to the review branch (reused if the branch already holds this digest), and open the pull request or reuse
 * the open one. A rejected push is recorded as failed with the bundle kept; retrying never reruns infrastructure.
 */
export async function submitPublication(actor: Actor, experimentId: string, raw: z.input<typeof submitInput>, deps: PublishDeps = {}): Promise<Submitted> {
  const input = submitInput.parse(raw);
  const env = await runtimeEnv(deps.env);
  const now = deps.now ?? new Date();
  assertNotPaused(env);
  const row = await rowFor(experimentId, input.publicationId);
  if (!["approved", "failed"].includes(row.status) || !row.approvedAt || row.approvedDigest !== row.bundleDigest) throw new PostError(`The publication is ${row.status}: only an approved bundle can be submitted.`, 409);
  const git = deps.git ?? githubPublisher(gitConfig(env));
  if (git.repo !== row.repo) throw new PostError(`The bundle was prepared for ${row.repo}, but the integration now points at ${git.repo}: prepare it again.`, 409);
  const access = await git.checkAccess();
  if (!access.ok) {
    const fingerprint = sha(`${access.repo}|${access.code}`);
    let alerted = false;
    if (row.alertedFingerprint !== fingerprint) {
      const send = deps.notify ?? (async (s: string, t: string) => (await import("@/lib/seo-intel/notify")).sendSeoAlert(s, t));
      alerted = await send(
        `Lab publication of ${experimentId} is waiting for repository access`,
        `${access.detail}\nNothing was written. The approved bundle (${row.bundleDigest.slice(0, 12)}) is kept; submit it again once ${access.repo} exists and the publishing token can push to it.`,
      ).catch(() => false);
    }
    const updated = await update(row.id, { lastError: access.detail, lastErrorCode: `prerequisite:${access.code}`, alertedFingerprint: fingerprint, alertedAt: alerted ? now : row.alertedAt, updatedAt: now });
    await audit(actor, "lab.publication.waiting", experimentId, { publication: row.id, repo: access.repo, code: access.code, alerted }, { severity: "warning" });
    return { status: "waiting", publication: view(updated ?? row), alerted, detail: access.detail };
  }
  const attempts = row.attempts + 1;
  try {
    const pushed = await git.push({
      branch: row.branch,
      base: access.defaultBranch,
      dir: row.directory,
      files: row.files,
      digest: row.bundleDigest,
      message: `Lab experiment ${experimentId}: reproducible code and results`,
    });
    const existing = await git.findOpenPr(row.branch);
    const pr: PrRef =
      existing ??
      (await git.openPr({
        branch: row.branch,
        base: access.defaultBranch,
        title: `Lab experiment ${experimentId}`,
        body: `Reproducible code, sanitised results, cost and verified teardown of experiment \`${experimentId}\`.\n\nBundle digest \`${row.bundleDigest}\`, approved by the owner. Review before merging; nothing here applies infrastructure (\`./reproduce.sh\` runs fixtures only).`,
      }));
    const updated = await update(row.id, {
      status: "submitted",
      baseBranch: access.defaultBranch,
      prNumber: pr.number,
      prUrl: pr.url,
      headSha: pushed.headSha,
      submittedAt: now,
      attempts,
      lastError: null,
      lastErrorCode: null,
      updatedAt: now,
    });
    await audit(actor, "lab.publication.submitted", experimentId, { publication: row.id, repo: row.repo, branch: row.branch, pr: pr.number, head: pushed.headSha, reusedCommit: pushed.reused, reusedPr: Boolean(existing) }, {});
    return { status: "submitted", publication: view(updated ?? row), alerted: false };
  } catch (e) {
    if (!(e instanceof PublishError)) throw e;
    const updated = await update(row.id, { status: "failed", attempts, lastError: e.message, lastErrorCode: e.code, updatedAt: now });
    await audit(actor, "lab.publication.failed", experimentId, { publication: row.id, code: e.code, attempts }, { severity: "warning" });
    return { status: "failed", publication: view(updated ?? row), alerted: false, detail: e.message };
  }
}

export type EventResult = { publication: PublicationView; replay: boolean };

/** Apply one pull request event. Each delivery applies once; a merge fixes the merge commit, which never changes. */
export async function recordPrEvent(actor: Actor, experimentId: string, raw: z.input<typeof eventInput>, deps: PublishDeps = {}): Promise<EventResult> {
  const input = eventInput.parse(raw);
  const now = deps.now ?? new Date();
  const db = await getDb();
  const [row] = await db
    .select()
    .from(schema.labPublication)
    .where(and(eq(schema.labPublication.experimentId, experimentId), eq(schema.labPublication.prNumber, input.prNumber)))
    .orderBy(desc(schema.labPublication.submittedAt))
    .limit(1);
  if (!row) throw new PostError("No publication has this pull request.", 404);
  if (row.deliveries.includes(input.deliveryId)) return { publication: view(row), replay: true };
  const deliveries = [...row.deliveries, input.deliveryId].slice(-200);
  let set: Partial<typeof schema.labPublication.$inferInsert> = { deliveries, updatedAt: now };
  if (input.action === "closed" && input.merged) {
    if (!input.mergeSha) throw new PostError("A merge event names its merge commit.", 422);
    if (row.mergeSha && row.mergeSha !== input.mergeSha) throw new PostError("The publication is already merged at another commit; the merge commit never changes.", 409);
    if (row.status === "superseded") throw new PostError("A superseded bundle cannot be marked merged: submit the current bundle.", 409);
    set = { ...set, status: "merged", mergeSha: input.mergeSha, mergedAt: row.mergedAt ?? now, headSha: input.headSha };
  } else if (input.action === "closed") {
    if (row.status === "submitted") set = { ...set, status: "closed" };
  } else if (input.action === "reopened") {
    if (row.status === "closed") set = { ...set, status: "submitted", headSha: input.headSha };
  } else if (row.status === "submitted") set = { ...set, headSha: input.headSha };
  const [updated] = await db
    .update(schema.labPublication)
    .set(set)
    .where(and(eq(schema.labPublication.id, row.id), eq(schema.labPublication.updatedAt, row.updatedAt)))
    .returning();
  if (!updated) {
    const again = await rowFor(experimentId, row.id);
    if (again.deliveries.includes(input.deliveryId)) return { publication: view(again), replay: true };
    throw new PostError("The publication changed while the event was applied: send it again.", 409);
  }
  await audit(actor, "lab.publication.event", experimentId, { publication: row.id, delivery: input.deliveryId, action: input.action, merged: input.merged, status: updated.status }, {});
  return { publication: view(updated), replay: false };
}

/** Read the pull request from GitHub and apply its state as an event (for when no callback arrives). */
export async function syncPublication(actor: Actor, experimentId: string, raw: z.input<typeof syncInput>, deps: PublishDeps = {}): Promise<EventResult> {
  const input = syncInput.parse(raw);
  const env = await runtimeEnv(deps.env);
  assertNotPaused(env);
  const row = await rowFor(experimentId, input.publicationId);
  if (!row.prNumber) throw new PostError("The publication has no pull request yet.", 409);
  const git = deps.git ?? githubPublisher(gitConfig(env));
  const pr = await git.getPr(row.prNumber);
  const action = pr.state === "closed" ? "closed" : "synchronize";
  return recordPrEvent(actor, experimentId, { deliveryId: `sync:${pr.headSha}:${pr.state}:${pr.merged ? pr.mergeSha : "-"}`, prNumber: row.prNumber, action, merged: pr.merged, headSha: pr.headSha, mergeSha: pr.mergeSha }, deps);
}

/** Link the merged, reviewed commit to one revision of an article. The commit is fixed; a newer revision may relink. */
export async function linkArticle(actor: Actor, experimentId: string, raw: z.input<typeof linkInput>, deps: PublishDeps = {}): Promise<PublicationView> {
  const input = linkInput.parse(raw);
  const now = deps.now ?? new Date();
  const row = await rowFor(experimentId, input.publicationId);
  if (row.status !== "merged" || !row.mergeSha) throw new PostError("Only a merged publication can be linked: its reviewed commit is what the article cites.", 409);
  const db = await getDb();
  const [p] = await db.select({ id: schema.post.id }).from(schema.post).where(eq(schema.post.id, input.postId));
  if (!p) throw new PostError("No such article.", 404);
  const [rev] = await db.select().from(schema.revision).where(eq(schema.revision.id, input.revisionId));
  if (!rev || rev.entity !== "post" || rev.entityId !== input.postId) throw new PostError("The revision is not one of this article's revisions.", 409);
  const updated = await update(row.id, { articlePostId: input.postId, articleRevisionId: input.revisionId, linkedBy: who(actor), linkedAt: now, updatedAt: now }, eq(schema.labPublication.status, "merged"));
  if (!updated) throw new PostError("The publication changed while it was being linked.", 409);
  await audit(actor, "lab.publication.linked", experimentId, { publication: row.id, merge: row.mergeSha, post: input.postId, revision: input.revisionId, version: rev.version }, {});
  return view(updated);
}

export async function publicationView(experimentId: string) {
  const db = await getDb();
  const rows = await db.select().from(schema.labPublication).where(eq(schema.labPublication.experimentId, experimentId)).orderBy(desc(schema.labPublication.createdAt));
  const cfg = gitConfig(await runtimeEnv());
  return { repo: cfg.repo, paused: cfg.paused, configured: Boolean(cfg.token), publications: rows.map(view) };
}

/** The bundle's files exactly as checked and approved, for review. */
export async function publicationFiles(experimentId: string, id: string) {
  const row = await rowFor(experimentId, id);
  return { id: row.id, digest: row.bundleDigest, status: row.status, findings: row.findings, files: row.files };
}

export type EvidenceReport = { ok: true; filename: string; html: string; items: number } | { ok: false; regenerate: Regenerate[] };

/**
 * The downloadable evidence report of a publication (D-433). Its evidence is checked again exactly as for export; each
 * still is embedded from its private `export` copy, whose bytes must hash to the recorded checksum, belong to the same
 * original and branding as the published copy and differ from the original. Anything that fails is returned as the
 * list of files to regenerate, and no report is made. Clips and recordings link their published branded copy.
 */
export async function evidenceReport(actor: Actor, experimentId: string, publicationId: string, deps: PublishDeps = {}): Promise<EvidenceReport> {
  const now = deps.now ?? new Date();
  const row = await rowFor(experimentId, publicationId);
  if (row.status === "blocked" || row.status === "superseded") return { ok: false, regenerate: regenerateList(row.findings) };
  const db = await getDb();
  const [exp] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, experimentId));
  const [run] = await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.id, row.runId));
  if (!exp || !run) throw new PostError("The publication's experiment or run is gone.", 409);
  const brand = deps.brand ?? (await activeBrand());
  const evidence = await evidenceFor(run.id, row.summaryId, run.sourceDigest, { ...deps, brand });
  const findings: BundleFinding[] = [...evidence.findings];
  const items: ReportItem[] = [];
  for (const link of evidence.links) {
    const base = { assetId: link.assetId, kind: link.kind, caption: link.caption, altText: link.altText, masterSha256: link.masterSha256, brandVersion: link.brandVersion };
    if ((MOTION_KINDS as readonly string[]).includes(link.kind)) {
      items.push({ ...base, sha256: link.sha256, url: link.url });
      continue;
    }
    const [exportCopy] = await db
      .select()
      .from(schema.labMediaDerivative)
      .where(and(eq(schema.labMediaDerivative.assetId, link.assetId), eq(schema.labMediaDerivative.variant, "export"), eq(schema.labMediaDerivative.masterSha256, link.masterSha256), eq(schema.labMediaDerivative.brandDigest, link.brandDigest), inArray(schema.labMediaDerivative.status, ["ready", "published"])));
    const body = exportCopy?.body ?? null;
    if (!exportCopy || !body || !exportCopy.sha256 || !exportCopy.contentType || sha(body) !== exportCopy.sha256 || exportCopy.sha256 === link.masterSha256) {
      findings.push({ code: "missing_export", path: `evidence:${link.assetId}`, detail: `The ${link.kind} has no intact MOKS-Labs branded export copy: brand it again from its original.` });
      continue;
    }
    items.push({ ...base, sha256: exportCopy.sha256, embedded: { contentType: exportCopy.contentType, bytes: body } });
  }
  if (findings.length) {
    await audit(actor, "lab.publication.report_blocked", experimentId, { publication: row.id, findings: findings.map((f) => `${f.code}@${f.path}`) }, { severity: "warning" });
    return { ok: false, regenerate: regenerateList(findings) };
  }
  const settings = brand.settings ?? (await activeBrand()).settings;
  const html = evidenceReportHtml({
    experimentId,
    title: exp.title,
    publicationId: row.id,
    bundleDigest: row.bundleDigest,
    generatedAt: now.toISOString(),
    mark: markLabel(settings),
    verification: runVerification(),
    items,
  });
  await audit(actor, "lab.publication.report", experimentId, { publication: row.id, items: items.length, digest: sha(html) }, {});
  return { ok: true, filename: `${experimentId}-evidence-${row.bundleDigest.slice(0, 12)}.html`, html, items: items.length };
}
