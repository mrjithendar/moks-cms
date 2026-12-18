import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { shownLines } from "@/lib/editorial/reverify";

/**
 * Signed Lab evidence v3 (KAN-195 with KAN-182, D-408). Pure: no database, no network.
 *
 * The Lab Manager (seo-agent app/execution/lab_evidence.py) signs each run's evidence with a per-run key derived from
 * SEO_LAB_EVIDENCE_KEY, which only the seo-agent holds. The web app cannot check that HMAC itself; at ingestion it asks
 * the Lab Manager (evidence-ingest.ts), runs its own checks, and countersigns with a key only the web app holds
 * (`countersignKey`). A reader's "signed" pass needs a countersigned row whose envelope still matches the record on
 * the page (`checkSignedEvidence`). Neither the Lab Manager nor the web app alone can produce one.
 *
 * Nothing here weakens attestation v1/v2: a record without v3 evidence is judged exactly as before.
 */

export const EVIDENCE_VERSION = 3;
const COUNTERSIGN_CONTEXT = "moks-cms/lab-evidence-countersign v1";
/** How long after the lab signed it the CMS still accepts evidence (a draft flow may wait on other steps). */
export const INGEST_MAX_AGE_MS = 6 * 3600_000;
/** Clock skew allowed between the Lab Manager and the web app. */
export const CLOCK_SKEW_MS = 5 * 60_000;
export const EVIDENCE_KINDS = ["container", "kubernetes", "gui", "emulation", "live-read"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** Why the CMS did not accept evidence; a fixed set (the metric's reason label and the admin page's words). */
export const INGEST_REJECTIONS = [
  "malformed",
  "no countersign key",
  "draft not found",
  "signed for another draft",
  "signed for another article",
  "stale",
  "signed in the future",
  "expired",
  "lab signature does not verify",
  "replayed",
  "media upload missing",
  "media does not match",
  // KAN-252 (D-452): desktop evidence from the worker-4 Lab desktop.
  "draft not open",
  "revision changed",
  "sensitive content",
  "media not checked",
  "media unreadable",
  "watermark unavailable",
] as const;
export type IngestRejection = (typeof INGEST_REJECTIONS)[number];

/** Why a record on a page does not get the signed level (bounded). */
export const SIGNED_FAILURES = [
  "no evidence",
  "not accepted",
  "countersignature does not match",
  "envelope changed",
  "for another article",
  "expired",
  "for another mode",
  "for another command",
  "the lab saw it fail",
  "output changed after the lab signed it",
  "for another revision",
] as const;
export type SignedFailure = (typeof SIGNED_FAILURES)[number];

type Rec = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const obj = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);

export type EvidenceItem = { block: number | null; command_sha256: string; exit_code: number | null; timed_out: boolean; output_sha256: string; output_chars: number };
export type EvidenceMedia = { sha256: string; mime: string; bytes: number; redaction: "checked" | "unchecked" };

/** The envelope as the Lab Manager signs it (lab_evidence.build_envelope), with `lab_sig`. */
export type Envelope = {
  v: 3;
  record_schema: number;
  kid: { scheme: string; target: string; job_uid: string; attempt: number };
  subject: { article_id: string | null; revision_id: string | null };
  target: string;
  mode: string;
  kind: EvidenceKind;
  job: { name: string; uid: string; attempt: number; node: string | null };
  image_digest: string | null;
  recipe_digest: string | null;
  os: string;
  arch: string | null;
  emulated: boolean;
  emulators: string[];
  runtime_class: string | null;
  api_token: boolean | null;
  tools: Record<string, string>;
  times: { created_at: string | null; finished_at: string | null; duration_ms: number | null; signed_at: string; expires_at: string };
  items: EvidenceItem[];
  media: EvidenceMedia[];
  cleanup: { job_deleted: boolean | null };
  lab_sig: string;
};

/**
 * JSON with sorted keys and no spaces, as Python's `json.dumps(sort_keys=True, separators=(",", ":"),
 * ensure_ascii=False)` writes it. The envelope has no floats (sizes and durations are integers), so numbers match.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Rec).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export const sha256Hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
/** sha256 of a command as readers see it (seo-agent verification_record.command_digest). */
export const commandSha256 = (command: string) => sha256Hex(shownLines(command).join("\n"));
export const envelopeSha256 = (env: unknown) => sha256Hex(canonicalJson(env));

/**
 * The web app's countersigning key: LAB_EVIDENCE_COUNTERSIGN_KEY (32+ characters), else derived from
 * BETTER_AUTH_SECRET. The seo-agent must never be given either. Null without one: then nothing is accepted.
 */
export function countersignKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  const own = env.LAB_EVIDENCE_COUNTERSIGN_KEY ?? "";
  const secret = own.length >= 32 ? own : (env.BETTER_AUTH_SECRET ?? "");
  return secret.length >= 32 ? createHmac("sha256", secret).update(COUNTERSIGN_CONTEXT).digest() : null;
}

/** What the CMS countersigns: the row id, the envelope's sha256, its subject and when. */
export type CountersignBody = { id: string; envelope_sha256: string; article_id: string | null; revision_id: string | null; countersigned_at: string };
export function countersign(key: Buffer, body: CountersignBody): string {
  return createHmac("sha256", key).update(canonicalJson({ ...body, status: "accepted" }), "utf8").digest("hex");
}
export function countersignatureValid(key: Buffer | null, body: CountersignBody, sig: string | null | undefined): boolean {
  if (!key || !sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(countersign(key, body), "hex"), Buffer.from(sig, "hex"));
}

/** A shape check of a v3 envelope as it arrives (untrusted: a flow-run pod posts it). Null when malformed. */
export function parseEnvelope(raw: unknown): Envelope | null {
  const e = obj(raw);
  if (!e || e.v !== EVIDENCE_VERSION || !/^[0-9a-f]{64}$/.test(str(e.lab_sig))) return null;
  const kid = obj(e.kid);
  const job = obj(e.job);
  const subject = obj(e.subject);
  const times = obj(e.times);
  if (!kid || !job || !subject || !times) return null;
  if (!str(job.uid) || str(job.uid) !== str(kid.job_uid) || !Number.isInteger(job.attempt) || job.attempt !== kid.attempt || (job.attempt as number) < 1) return null;
  if (!str(e.target) || str(e.target) !== str(kid.target) || !str(e.mode) || !(EVIDENCE_KINDS as readonly string[]).includes(str(e.kind))) return null;
  if (Number.isNaN(Date.parse(str(times.signed_at))) || Number.isNaN(Date.parse(str(times.expires_at)))) return null;
  if (!Array.isArray(e.items) || !e.items.length || e.items.length > 50) return null;
  for (const i of e.items) {
    const it = obj(i);
    if (!it || !/^[0-9a-f]{64}$/.test(str(it.command_sha256)) || !/^[0-9a-f]{64}$/.test(str(it.output_sha256))) return null;
  }
  if (!Array.isArray(e.media) || e.media.length > 10) return null;
  for (const m of e.media) {
    const it = obj(m);
    if (!it || !/^[0-9a-f]{64}$/.test(str(it.sha256))) return null;
  }
  return e as unknown as Envelope;
}

/**
 * The CMS's own checks before it asks the Lab Manager and countersigns: the subject is this draft and its article, the
 * evidence is fresh (signed within INGEST_MAX_AGE_MS, not in the future, not expired), and every capture it names was
 * uploaded to this site's capture folder with the same checksum. Pure: the caller looks up the draft and media rows.
 */
export function checkIngest(
  env: Envelope,
  ctx: {
    draftId: string;
    draftArticleId: string | null;
    now: Date;
    /** Media rows the flow named, by sha256: their stored checksum, status and folder. */
    media: Map<string, { checksum: string | null; status: string; context: string }>;
  },
): IngestRejection | null {
  if (env.subject.revision_id !== ctx.draftId) return "signed for another draft";
  if (ctx.draftArticleId && env.subject.article_id && env.subject.article_id !== ctx.draftArticleId) return "signed for another article";
  const now = ctx.now.getTime();
  const signed = Date.parse(env.times.signed_at);
  if (signed > now + CLOCK_SKEW_MS) return "signed in the future";
  if (now - signed > INGEST_MAX_AGE_MS) return "stale";
  if (Date.parse(env.times.expires_at) <= now) return "expired";
  for (const m of env.media) {
    const row = ctx.media.get(m.sha256);
    if (!row) return "media upload missing";
    if (row.checksum !== m.sha256 || row.status !== "ready" || !row.context.startsWith("seo/captures")) return "media does not match";
  }
  return null;
}

/** A stored evidence row as the reader's check needs it. */
export type EvidenceRow = {
  id: string;
  articleId: string | null;
  revisionId: string | null;
  status: string;
  envelope: unknown;
  envelopeSha256: string;
  cmsSig: string | null;
  countersignedAt: string | null;
};

/** Facts the page may state about where a signed example ran (never the node, the Job or the digests). */
export type SignedFacts = { kind: EvidenceKind; target: string; emulators: string[]; apiToken: boolean | null; jobDeleted: boolean | null; arch: string | null };

export type SignedCheck = { ok: true; at: string; facts: SignedFacts } | { ok: false; reason: SignedFailure };

/**
 * Whether this record's pass is backed by countersigned v3 evidence: the row is accepted and countersigned by this
 * site, its envelope is unchanged, it is for this article and draft, it has not expired, and it has an item for this
 * record's command (and block) that exited 0, did not time out, and printed exactly the output the record stores.
 */
export function checkSignedEvidence(
  r: Rec,
  row: EvidenceRow | undefined,
  key: Buffer | null,
  ctx: {
    articleId?: string | null;
    revisionIds?: ReadonlySet<string> | null;
    now: Date;
    /** KAN-252: each draft's current revision ("sha256:…" of its body). Desktop evidence needs its draft here. */
    draftRevisions?: ReadonlyMap<string, string | null> | null;
  },
): SignedCheck {
  if (!row || str(r.lab_evidence_id) !== row.id) return { ok: false, reason: "no evidence" };
  if (row.status !== "accepted" || !row.countersignedAt) return { ok: false, reason: "not accepted" };
  const body: CountersignBody = { id: row.id, envelope_sha256: row.envelopeSha256, article_id: row.articleId, revision_id: row.revisionId, countersigned_at: row.countersignedAt };
  if (!countersignatureValid(key, body, row.cmsSig)) return { ok: false, reason: "countersignature does not match" };
  if (envelopeSha256(row.envelope) !== row.envelopeSha256) return { ok: false, reason: "envelope changed" };
  const env = parseEnvelope(row.envelope);
  if (!env) return { ok: false, reason: "envelope changed" };
  if (ctx.articleId && row.articleId && row.articleId !== ctx.articleId) return { ok: false, reason: "for another article" };
  if (ctx.revisionIds && row.revisionId && !ctx.revisionIds.has(row.revisionId)) return { ok: false, reason: "for another article" };
  // KAN-252 (D-452): desktop evidence is bound to one revision of one draft. It counts only where the caller knows
  // that draft's current revision and it is the one the run was submitted for; without that it fails closed.
  if (isDesktopEnvelope(row.envelope)) {
    const current = row.revisionId ? ctx.draftRevisions?.get(row.revisionId) : undefined;
    if (!current || current !== desktopRevisionOf(row.envelope)) return { ok: false, reason: "for another revision" };
  }
  if (Date.parse(env.times.expires_at) <= ctx.now.getTime()) return { ok: false, reason: "expired" };
  if (env.mode !== (str(r.mode) || "sandbox")) return { ok: false, reason: "for another mode" };
  const digest = commandSha256(str(r.command));
  const item = env.items.find((i) => i.command_sha256 === digest && (i.block == null || i.block === r.block));
  if (!item) return { ok: false, reason: "for another command" };
  if (item.exit_code !== 0 || item.timed_out) return { ok: false, reason: "the lab saw it fail" };
  if (item.output_sha256 !== sha256Hex(str(r.output))) return { ok: false, reason: "output changed after the lab signed it" };
  return {
    ok: true,
    at: env.times.signed_at,
    facts: { kind: env.kind, target: env.target, emulators: env.emulators ?? [], apiToken: env.api_token, jobDeleted: env.cleanup?.job_deleted ?? null, arch: env.arch },
  };
}

/**
 * Plain words for where a signed example ran, from the signed kind only. An emulated service or CPU is never called
 * the real one, and a run outside the Lab target is not said to have run on it.
 */
export function signedEnvironmentLabel(f: SignedFacts): string {
  if (f.target === DESKTOP_TARGET) return "Run by the site owner on the MOKS Lab desktop (worker-4), not in a short-lived sandbox";
  const where = f.target === "linux-lab" ? " on the dedicated Lab worker" : "";
  switch (f.kind) {
    case "live-read":
      return "Read-only access to a live Kubernetes cluster";
    case "kubernetes":
      return `Short-lived lab container with its own temporary Kubernetes cluster${where}`;
    case "gui":
      return `Short-lived lab desktop session${where}`;
    case "emulation":
      return `Short-lived lab container${where}, against emulated services or CPU (not the real cloud service)`;
    default:
      return `Short-lived lab container${where}`;
  }
}

/** KAN-252 (D-452): the Lab target, mode and source of evidence submitted from the worker-4 Lab desktop. */
export const DESKTOP_TARGET = "worker-4-desktop";
export const DESKTOP_MODE = "desktop";
export const DESKTOP_SOURCE = "desktop";
/** Whether a stored or arriving envelope came from the Lab desktop (operator-attested, revision-bound). */
export function isDesktopEnvelope(env: unknown): boolean {
  const e = obj(env);
  return !!e && (e.source === DESKTOP_SOURCE || e.target === DESKTOP_TARGET);
}
/** The draft revision ("sha256:…") a desktop envelope was submitted for, or null. */
export function desktopRevisionOf(env: unknown): string | null {
  const r = obj(obj(env)?.revision);
  const sha = r ? str(r.sha256) : "";
  return /^sha256:[0-9a-f]{64}$/.test(sha) ? sha : null;
}

/** Captures a reader may see: only those the Lab marked as checked for secrets. Others are for staff only. */
export const readerMedia = (env: Envelope) => env.media.filter((m) => m.redaction === "checked");
