import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { migrateDb } from "@/db/migrate";

vi.mock("server-only", () => ({}));

const {
  CLOCK_SKEW_MS,
  INGEST_MAX_AGE_MS,
  canonicalJson,
  checkIngest,
  checkSignedEvidence,
  commandSha256,
  countersign,
  countersignKey,
  countersignatureValid,
  envelopeSha256,
  parseEnvelope,
  readerMedia,
  sha256Hex,
  signedEnvironmentLabel,
} = await import("@/lib/lab/signed-evidence");
const { ingestLabEvidence, evidenceRows, evidenceSummary, LabEvidenceUnavailable } = await import("@/lib/lab/evidence-ingest");
const { summarizeVerification, canonicalRecordJson, labAttestationKey } = await import("@/lib/editorial/verification-summary");

/**
 * KAN-195 (D-408): signed Lab evidence v3. The Lab Manager signs with a per-run key only it can derive; the CMS checks
 * subject, freshness, media and replay, asks the Lab Manager to confirm its signature, and countersigns. A reader's
 * page shows the signed level only for a countersigned row whose envelope still matches the record.
 */

// An envelope exactly as seo-agent lab_evidence.evidence_for_run produced it (KEY "k"*40, NOW 2026-12-16T12:00Z), and
// the sha256 of Python's canonical JSON of it: the two languages must serialise it the same way.
const PY_ENVELOPE = {
  v: 3, record_schema: 2, kid: { scheme: "run-hmac-sha256", target: "linux-lab", job_uid: "uid-1", attempt: 1 },
  subject: { article_id: "post-1", revision_id: "draft-1" }, target: "linux-lab", mode: "sandbox", kind: "container",
  job: { name: "seo-lab-abc", uid: "uid-1", attempt: 1, node: "lab-node-1" }, image_digest: "sha256:" + "b".repeat(64), recipe_digest: null,
  os: "linux", arch: "amd64", emulated: false, emulators: [], runtime_class: null, api_token: false, tools: { pg_dump: "17.2" },
  times: { created_at: "2026-12-16T11:59:30+00:00", finished_at: "2026-12-16T11:59:55+00:00", duration_ms: 25000, signed_at: "2026-12-16T12:00:00+00:00", expires_at: "2027-01-15T12:00:00+00:00" },
  items: [{ block: null, command_sha256: "1be87d766199500863a84f510750c38ea56d6338c5fa015f3eec26764fc21e4f", exit_code: 0, timed_out: false, output_sha256: "46cf9904de51041d061970dccb7a8711025196dae9550f78d165e19b151cd697", output_chars: 20 }],
  media: [], cleanup: { job_deleted: true }, lab_sig: "8f8741c859cc336d2babb57db49aca62fbb754bb813f602f79108ee8451fc69d",
};
const PY_SHA = "c6a8472a776580d3b8e55e701cb81d9600537274bd6002f98940b60d24b01fa8";
const CMD = "pg_dump -Fc shop > shop.dump";
const OUTPUT = "dumped 3 tables — ok";
const NOW = new Date("2026-12-16T12:00:00Z");
const ENV = { LAB_EVIDENCE_COUNTERSIGN_KEY: "c".repeat(40) };
const KEY = countersignKey(ENV)!;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe("signed Lab evidence v3: pure checks", () => {
  it("serialises and hashes the envelope as the seo-agent does, and commands and output as records do", () => {
    expect(envelopeSha256(PY_ENVELOPE)).toBe(PY_SHA);
    expect(commandSha256(CMD)).toBe(PY_ENVELOPE.items[0]!.command_sha256);
    expect(sha256Hex(OUTPUT)).toBe(PY_ENVELOPE.items[0]!.output_sha256);
    expect(canonicalJson({ b: 1, a: [true, null, "é"] })).toBe('{"a":[true,null,"é"],"b":1}');
    expect(parseEnvelope(PY_ENVELOPE)).not.toBeNull();
  });

  it("refuses malformed envelopes: older versions, a missing signature, a Job that does not match its key id, no items", () => {
    type Job = { uid: string; attempt: number };
    const bad = (f: (e: Record<string, unknown>) => void) => {
      const e = clone(PY_ENVELOPE) as Record<string, unknown>;
      f(e);
      return parseEnvelope(e);
    };
    expect(parseEnvelope({ v: 2, sig: "x" })).toBeNull();
    expect(bad((e) => delete e.lab_sig)).toBeNull();
    expect(bad((e) => ((e.job as Job).uid = "uid-2"))).toBeNull();
    expect(bad((e) => ((e.job as Job).attempt = 2))).toBeNull();
    expect(bad((e) => (e.target = "cluster"))).toBeNull();
    expect(bad((e) => (e.kind = "real-cloud"))).toBeNull();
    expect(bad((e) => (e.items = []))).toBeNull();
    expect(bad((e) => (e.media = [{ sha256: "nope" }]))).toBeNull();
  });

  it("uses the web app's own key, never one shorter than 32 characters", () => {
    expect(countersignKey({})).toBeNull();
    expect(countersignKey({ LAB_EVIDENCE_COUNTERSIGN_KEY: "short" })).toBeNull();
    expect(countersignKey({ BETTER_AUTH_SECRET: "s".repeat(40) })).not.toBeNull();
    expect(countersignKey({ LAB_EVIDENCE_COUNTERSIGN_KEY: "c".repeat(40), BETTER_AUTH_SECRET: "s".repeat(40) })!.equals(KEY)).toBe(true);
  });

  const ctx = (over: Partial<Parameters<typeof checkIngest>[1]> = {}) => ({ draftId: "draft-1", draftArticleId: "post-1", now: NOW, media: new Map(), ...over });

  it("checks the subject, freshness and expiry at ingestion", () => {
    const env = parseEnvelope(PY_ENVELOPE)!;
    expect(checkIngest(env, ctx())).toBeNull();
    expect(checkIngest(env, ctx({ draftId: "draft-2" }))).toBe("signed for another draft");
    expect(checkIngest(env, ctx({ draftArticleId: "post-2" }))).toBe("signed for another article");
    expect(checkIngest(env, ctx({ now: new Date(NOW.getTime() + INGEST_MAX_AGE_MS + 1) }))).toBe("stale");
    expect(checkIngest(env, ctx({ now: new Date(NOW.getTime() - CLOCK_SKEW_MS - 1) }))).toBe("signed in the future");
    const short = parseEnvelope({ ...clone(PY_ENVELOPE), times: { ...PY_ENVELOPE.times, expires_at: "2026-12-16T12:30:00+00:00" } })!;
    expect(checkIngest(short, ctx({ now: new Date("2026-12-16T13:00:00Z") }))).toBe("expired");
  });

  it("requires every capture the evidence names to be uploaded to the capture folder with the same checksum", () => {
    const sha = "d".repeat(64);
    const env = parseEnvelope({ ...clone(PY_ENVELOPE), media: [{ sha256: sha, mime: "image/png", bytes: 10, redaction: "unchecked" }] })!;
    expect(checkIngest(env, ctx())).toBe("media upload missing");
    expect(checkIngest(env, ctx({ media: new Map([[sha, { checksum: sha, status: "ready", context: "library" }]]) }))).toBe("media does not match");
    expect(checkIngest(env, ctx({ media: new Map([[sha, { checksum: sha, status: "failed", context: "seo/captures" }]]) }))).toBe("media does not match");
    expect(checkIngest(env, ctx({ media: new Map([[sha, { checksum: sha, status: "ready", context: "seo/captures" }]]) }))).toBeNull();
    // Captures not checked for secrets stay staff-only.
    expect(readerMedia(env)).toEqual([]);
  });

  const row = (over: Partial<{ envelope: unknown; status: string; articleId: string | null; revisionId: string | null; at: string }> = {}) => {
    const envelope = over.envelope ?? PY_ENVELOPE;
    const at = over.at ?? NOW.toISOString();
    const body = { id: "11111111-1111-4111-8111-111111111111", envelope_sha256: envelopeSha256(envelope), article_id: over.articleId ?? "post-1", revision_id: over.revisionId ?? "draft-1", countersigned_at: at };
    return { id: body.id, articleId: body.article_id, revisionId: body.revision_id, status: over.status ?? "accepted", envelope, envelopeSha256: body.envelope_sha256, cmsSig: countersign(KEY, body), countersignedAt: at };
  };
  const record = (over: Record<string, unknown> = {}) => ({ lab_evidence_id: "11111111-1111-4111-8111-111111111111", mode: "sandbox", command: CMD, output: OUTPUT, block: 1, ...over });
  const now = { now: NOW, articleId: "post-1", revisionIds: new Set(["draft-1"]) };

  it("passes a genuine countersigned record and states only signed facts", () => {
    const got = checkSignedEvidence(record(), row(), KEY, now);
    expect(got).toEqual({ ok: true, at: "2026-12-16T12:00:00+00:00", facts: { kind: "container", target: "linux-lab", emulators: [], apiToken: false, jobDeleted: true, arch: "amd64" } });
  });

  it.each([
    ["no evidence", () => checkSignedEvidence(record(), undefined, KEY, now)],
    ["no evidence", () => checkSignedEvidence(record({ lab_evidence_id: "other" }), row(), KEY, now)],
    ["not accepted", () => checkSignedEvidence(record(), row({ status: "rejected" }), KEY, now)],
    ["countersignature does not match", () => checkSignedEvidence(record(), row(), countersignKey({ LAB_EVIDENCE_COUNTERSIGN_KEY: "x".repeat(40) }), now)],
    ["countersignature does not match", () => checkSignedEvidence(record(), row(), null, now)],
    ["countersignature does not match", () => checkSignedEvidence(record(), { ...row(), articleId: "post-2" }, KEY, now)],
    ["envelope changed", () => checkSignedEvidence(record(), { ...row(), envelope: { ...clone(PY_ENVELOPE), tools: { pg_dump: "99" } } }, KEY, now)],
    ["for another article", () => checkSignedEvidence(record(), row({ articleId: "post-2" }), KEY, now)],
    ["for another article", () => checkSignedEvidence(record(), row({ revisionId: "draft-9" }), KEY, now)],
    ["expired", () => checkSignedEvidence(record(), row(), KEY, { ...now, now: new Date("2027-02-01T00:00:00Z") })],
    ["for another mode", () => checkSignedEvidence(record({ mode: "k3s-ro" }), row(), KEY, now)],
    ["for another command", () => checkSignedEvidence(record({ command: "pg_dump -Fc other > other.dump" }), row(), KEY, now)],
    ["output changed after the lab signed it", () => checkSignedEvidence(record({ output: "dumped 4 tables — ok" }), row(), KEY, now)],
    ["the lab saw it fail", () => {
      const e = clone(PY_ENVELOPE);
      e.items[0]!.exit_code = 1;
      return checkSignedEvidence(record(), row({ envelope: e }), KEY, now);
    }],
  ])("refuses the signed level: %s", (reason, f) => {
    expect(f()).toEqual({ ok: false, reason });
  });

  it("never calls emulation the real cloud service, and names the Lab worker only for the Lab target", () => {
    const base = { emulators: [], apiToken: false, jobDeleted: true, arch: "amd64" };
    expect(signedEnvironmentLabel({ ...base, kind: "emulation", target: "linux-lab" })).toBe("Short-lived lab container on the dedicated Lab worker, against emulated services or CPU (not the real cloud service)");
    expect(signedEnvironmentLabel({ ...base, kind: "container", target: "cluster" })).toBe("Short-lived lab container");
    expect(signedEnvironmentLabel({ ...base, kind: "gui", target: "linux-lab" })).toBe("Short-lived lab desktop session on the dedicated Lab worker");
    expect(signedEnvironmentLabel({ ...base, kind: "kubernetes", target: "linux-lab" })).toContain("temporary Kubernetes cluster");
    expect(signedEnvironmentLabel({ ...base, kind: "live-read", target: "linux-lab" })).toBe("Read-only access to a live Kubernetes cluster");
  });

  it("countersignatures compare in constant time and reject junk", () => {
    const body = { id: "a", envelope_sha256: PY_SHA, article_id: null, revision_id: null, countersigned_at: NOW.toISOString() };
    expect(countersignatureValid(KEY, body, countersign(KEY, body))).toBe(true);
    expect(countersignatureValid(KEY, body, "zz")).toBe(false);
    expect(countersignatureValid(KEY, { ...body, id: "b" }, countersign(KEY, body))).toBe(false);
  });
});

describe("signed Lab evidence v3: the reader's page", () => {
  const BODY = ["Intro.", "```bash", CMD, "```"].join("\n");
  const ATT_KEY = labAttestationKey("agent-token-for-tests")!;
  const checksum = (r: Record<string, unknown>) => ({ ...r, checksum: sha256Hex(canonicalRecordJson(r)) });
  const rec = (over: Record<string, unknown> = {}) =>
    checksum({
      schema: 2, article_id: "post-1", revision_id: "draft-1", block: 1, mode: "sandbox", command: CMD,
      environment: { name: "Isolated sandbox container", arch: "amd64", conditions: [] }, tool_versions: {}, exit_status: 0, output: OUTPUT,
      outcome: "passed", verified_at: "2026-12-16T12:00:00+00:00", collector: "lab-manager", lab_attestation: null, lab_evidence_id: "11111111-1111-4111-8111-111111111111", ...over,
    });
  const evRow = (envelope: unknown = PY_ENVELOPE) => {
    const at = NOW.toISOString();
    const body = { id: "11111111-1111-4111-8111-111111111111", envelope_sha256: envelopeSha256(envelope), article_id: "post-1", revision_id: "draft-1", countersigned_at: at };
    return new Map([[body.id, { id: body.id, articleId: "post-1", revisionId: "draft-1", status: "accepted", envelope, envelopeSha256: body.envelope_sha256, cmsSig: countersign(KEY, body), countersignedAt: at }]]);
  };
  const sum = (over: Partial<Parameters<typeof summarizeVerification>[0]> = {}) =>
    summarizeVerification({ attestationKey: ATT_KEY, countersignKey: KEY, evidence: evRow(), records: [rec()], body: BODY, now: new Date("2026-12-17T00:00:00Z"), subject: { articleId: "post-1", revisionIds: new Set(["draft-1"]) }, ...over })!;

  it("shows the signed level for countersigned evidence and states where it ran", () => {
    const v = sum();
    expect(v.passed).toBe(1);
    expect(v.evidence[0]).toMatchObject({ outcome: "passed", attestation: "signed" });
    expect(v.environments).toEqual(["Short-lived lab container on the dedicated Lab worker (amd64)"]);
    expect(v.limitations.join(" ")).toContain("this site checked and countersigned it");
  });

  it("shows \"Verified by MOKS-Labs\" only when signed evidence verification succeeds (D-430)", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { HowWeTested } = await import("@/components/HowWeTested");
    const html = (v: ReturnType<typeof sum>) => renderToStaticMarkup(createElement(HowWeTested, { v }));
    const good = html(sum());
    expect(good).toContain("Verified by MOKS-Labs");
    expect(good).toContain('data-testid="verified-by-moks-labs"');
    for (const v of [sum({ countersignKey: null }), sum({ evidence: new Map() }), sum({ records: [rec({ output: "forged" })] })]) {
      expect(html(v)).not.toContain("Verified by MOKS-Labs");
    }
  });

  it("shows no pass without the countersign key, the row, or with a changed record (and no unsigned v2 to fall back on)", () => {
    for (const v of [sum({ countersignKey: null }), sum({ evidence: new Map() }), sum({ records: [rec({ output: "forged" })] })]) {
      expect(v.passed).toBe(0);
      expect(v.allPassed).toBe(false);
      expect(v.evidence[0]?.attestation).toBeUndefined();
    }
  });

  it("names emulation as emulation on the page", () => {
    const e = { ...clone(PY_ENVELOPE), kind: "emulation", emulated: true, emulators: ["localstack"] };
    const v = sum({ evidence: evRow(e) });
    expect(v.environments[0]).toContain("not the real cloud service");
    expect(v.limitations.join(" ")).toContain("emulated services or an emulated CPU, not the real cloud service");
  });
});

describe("signed Lab evidence v3: ingestion", () => {
  let pg: PGlite;
  let db: Db;
  let draftId: string;
  let postId: string;
  const verifyLab = vi.fn(async () => ({ valid: true, reason: "" }));

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    const [p] = await db
      .insert(schema.post)
      .values({ collection: "blog", slug: "pg-dump", title: "pg_dump", description: "A description long enough for the post table to accept it in this test of Lab evidence.", category: "kubernetes", tags: [], contentType: "tutorial", authorId: "admin", body: "x", status: "draft" })
      .returning();
    postId = p!.id;
    draftId = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot) values (${postId}, 'blog', 'generating', 1, '{}'::jsonb) returning id::text as id`))[0]!.id;
    verifyLab.mockClear();
  }, 60_000);
  afterEach(async () => pg.close());

  const envFor = (over: Record<string, unknown> = {}) => ({ ...clone(PY_ENVELOPE), subject: { article_id: postId, revision_id: draftId }, ...over });
  const ingest = (body: unknown, over: Partial<Parameters<typeof ingestLabEvidence>[1]> = {}) => ingestLabEvidence(body, { db, now: NOW, env: ENV, verifyLab, ...over });
  const stored = async () => rowsOf<{ status: string; reason: string | null; cms_sig: string | null }>(await db.execute(sql`select status, reason, cms_sig from lab_signed_evidence order by created_at, status`));

  it("accepts genuine evidence once, countersigned, and returns the same row for the same envelope", async () => {
    const first = await ingest({ draftId, envelope: envFor() });
    expect(first).toMatchObject({ ok: true, replay: false });
    expect(verifyLab).toHaveBeenCalledTimes(1);
    const again = await ingest({ draftId, envelope: envFor() });
    expect(again).toEqual({ ok: true, evidenceId: (first as { evidenceId: string }).evidenceId, replay: true });
    const rows = await stored();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("accepted");
    expect(rows[0]!.cms_sig).toMatch(/^[0-9a-f]{64}$/);
    const read = await evidenceRows([(first as { evidenceId: string }).evidenceId], db);
    const r = [...read.values()][0]!;
    expect(envelopeSha256(r.envelope)).toBe(r.envelopeSha256);
  });

  it("refuses a replay: another envelope for the same Job attempt", async () => {
    await ingest({ draftId, envelope: envFor() });
    const got = await ingest({ draftId, envelope: envFor({ tools: { pg_dump: "16" } }) });
    expect(got).toMatchObject({ ok: false, reason: "replayed" });
  });

  it("rejects a malformed body without asking the Lab Manager", async () => {
    expect(await ingest({ draftId: "", envelope: envFor() })).toMatchObject({ ok: false, reason: "malformed" });
    expect(await ingest({ draftId, envelope: { ...envFor(), v: 2 } })).toMatchObject({ ok: false, reason: "malformed" });
    expect(await ingest("junk")).toMatchObject({ ok: false, reason: "malformed" });
    expect(verifyLab).not.toHaveBeenCalled();
    expect(await stored()).toEqual([]);
  });

  it("rejects altered, stale, mismatched and unconfirmed evidence, and stores each rejection with its reason", async () => {
    expect(await ingest({ draftId, envelope: envFor() }, { verifyLab: async () => ({ valid: false, reason: "signature" }) })).toMatchObject({ ok: false, reason: "lab signature does not verify" });
    expect(await ingest({ draftId, envelope: envFor() }, { now: new Date(NOW.getTime() + INGEST_MAX_AGE_MS + 1) })).toMatchObject({ ok: false, reason: "stale" });
    expect(await ingest({ draftId: "00000000-0000-4000-8000-000000000000", envelope: envFor({ subject: { article_id: postId, revision_id: "00000000-0000-4000-8000-000000000000" } }) })).toMatchObject({ ok: false, reason: "draft not found" });
    expect(await ingest({ draftId, envelope: envFor({ subject: { article_id: postId, revision_id: "another" } }) })).toMatchObject({ ok: false, reason: "signed for another draft" });
    expect(await ingest({ draftId, envelope: envFor({ media: [{ sha256: "e".repeat(64), mime: "image/png", bytes: 3, redaction: "unchecked" }] }) })).toMatchObject({ ok: false, reason: "media upload missing" });
    expect(await ingest({ draftId, envelope: envFor() }, { env: {} })).toMatchObject({ ok: false, reason: "no countersign key" });
    const rows = await stored();
    expect(rows.every((r) => r.status === "rejected" && r.cms_sig === null)).toBe(true);
    expect(rows.map((r) => r.reason).sort()).toEqual(["draft not found", "lab signature does not verify", "media upload missing", "no countersign key", "signed for another draft", "stale"]);
    const s = await evidenceSummary(db, NOW);
    expect(s.week).toEqual({ accepted: 0, rejected: 6 });
    expect(JSON.stringify(s)).not.toContain("lab-node-1"); // no node or Job name on the admin page
  });

  it("accepts evidence whose capture was uploaded to the capture folder with the same checksum", async () => {
    const sha = "f".repeat(64);
    const m = rowsOf<{ id: string }>(
      await db.execute(sql`insert into media (filename, content_type, storage_key, size_bytes, uploaded_by, checksum_sha256, context) values ('lab-1.png', 'image/png', 'k1', 3, 'admin', ${sha}, 'seo/captures') returning id::text as id`),
    )[0]!;
    const env = envFor({ media: [{ sha256: sha, mime: "image/png", bytes: 3, redaction: "unchecked" }] });
    expect(await ingest({ draftId, envelope: env, media: [{ sha256: sha, mediaId: m.id }] })).toMatchObject({ ok: true });
  });

  it("stores nothing when ingestion is switched off (rollback), so the caller retries later", async () => {
    await expect(ingest({ draftId, envelope: envFor() }, { env: { ...ENV, LAB_EVIDENCE_INGEST: "off" } })).rejects.toBeInstanceOf(LabEvidenceUnavailable);
    expect(await stored()).toEqual([]);
  });

  it("the table refuses an accepted row without a countersignature", async () => {
    await expect(
      db.execute(sql`insert into lab_signed_evidence (job_uid, attempt, target, mode, kind, status, envelope, envelope_sha256) values ('u', 1, 'linux-lab', 'sandbox', 'container', 'accepted', '{}'::jsonb, 'x')`),
    ).rejects.toThrow();
  });
});
