import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { canonicalRecordJson, commandDigest, countRunnableExamples, labAttestationKey, publicText, summarizeVerification, verifyAttestation, verifyRecord, EVIDENCE_MAX_AGE_DAYS, LIVE_OUTPUT_WITHHELD } =
  await import(
  "@/lib/editorial/verification-summary"
);
const { HowWeTested } = await import("@/components/HowWeTested");

// Phase 10 (D-349): the reader's "How we tested this" section, from the lab's verification records.
const NOW = new Date("2026-12-16T00:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

/** The lab manager's key in these tests (seo-agent attestation_key of a made-up agent token). */
const KEY = labAttestationKey("agent-token-for-tests")!;
const sum = (i: Parameters<typeof summarizeVerification>[0]) => summarizeVerification({ attestationKey: KEY, ...i });

type AttestOpts = {
  mode?: string;
  at?: string;
  exitCode?: number;
  block?: number | null;
  key?: Buffer;
  /** 2 (default, KAN-182) or 1 (before KAN-182: no output, runtime or subject). */
  v?: 1 | 2;
  /** The output the lab signed (v2); the records below store "ok". */
  output?: string;
  runtime?: Record<string, unknown> | null;
  subject?: Record<string, unknown> | null;
};

/** What the lab manager signs for a run (seo-agent verification_record.attest_run). */
const attest = (command: string, opts: AttestOpts = {}) => {
  const mode = opts.mode ?? "sandbox";
  const item = { block: opts.block ?? null, command_sha256: commandDigest(command), exit_code: opts.exitCode ?? 0, timed_out: false };
  const body =
    opts.v === 1
      ? { v: 1, mode, at: opts.at ?? ago(1), items: [item] }
      : {
          v: 2,
          record_schema: 2,
          mode,
          at: opts.at ?? ago(1),
          items: [{ ...item, output_sha256: createHash("sha256").update(opts.output ?? "ok", "utf8").digest("hex") }],
          runtime:
            opts.runtime === undefined
              ? { mode, image_digest: "sha256:" + "a".repeat(64), arch: "arm64", emulated: false, runtime_class: null, api_token: false, cluster: null, job_deleted: true }
              : opts.runtime,
          subject: opts.subject === undefined ? { article_id: "post-1", revision_id: "draft-1" } : opts.subject,
        };
  return { ...body, sig: createHmac("sha256", opts.key ?? KEY).update(canonicalRecordJson(body), "utf8").digest("hex") };
};

/** A record as the lab writes it: its checksum covers everything else (seo-agent verification_record.checksum). */
const signed = (r: Record<string, unknown>) => ({ ...r, checksum: createHash("sha256").update(canonicalRecordJson(r), "utf8").digest("hex") });

const rec = (command: string, outcome: string, extra: Record<string, unknown> = {}) => {
  const r = unsigned(command, outcome, extra);
  return "checksum" in extra ? r : signed(r);
};

const unsigned = (command: string, outcome: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  // A pass the lab really saw carries its attestation, dated as the record is (an undated record: long ago).
  ...(outcome === "passed"
    ? { lab_attestation: attest(command, { mode: typeof extra.mode === "string" ? extra.mode : "sandbox", at: "verified_at" in extra ? (typeof extra.verified_at === "string" ? extra.verified_at : ago(EVIDENCE_MAX_AGE_DAYS + 2)) : ago(1) }) }
    : {}),
  schema: 1,
  article_id: "post-1",
  revision_id: "draft-1",
  block_id: "b1-abcdef01",
  category: "postgresql",
  mode: "sandbox",
  command,
  environment: { name: "Isolated sandbox container", arch: "arm64", image_digest: "sha256:" + "a".repeat(64), conditions: [] },
  tool_versions: { psql: "17.2" },
  exit_status: outcome === "passed" ? 0 : 1,
  output: "ok",
  outcome,
  verified_at: ago(1),
  collector: "lab-manager",
  ...extra,
});

const BODY = ["Intro.", "```bash", "pg_dump -Fc shop > shop.dump", "```", "", "```bash", "pg_restore --list shop.dump", "```", "", "```text", "just output", "```"].join("\n");

describe("verification summary (D-349)", () => {
  it("counts runnable fenced examples, not output or prose", () => {
    expect(countRunnableExamples(BODY)).toBe(2);
    expect(countRunnableExamples("```yaml verify=\"sandbox\"\na: 1\n```\n```json\n{}\n```")).toBe(1);
    expect(countRunnableExamples("no code")).toBe(0);
  });

  it("claims all examples only when every runnable example passed", () => {
    const v = sum({ records: [rec("pg_dump -Fc shop > shop.dump", "passed"), rec("pg_restore --list shop.dump", "passed")], body: BODY, now: NOW })!;
    expect(v.allPassed).toBe(true);
    expect(v).toMatchObject({ examples: 2, tested: 2, passed: 2 });
    expect(v.toolVersions).toEqual([{ name: "psql", version: "17.2" }]);
    expect(v.environments).toEqual(["Short-lived lab container (arm64)"]);
  });

  it("does not make an article-wide claim when only some examples were tested", () => {
    const v = sum({ records: [rec("pg_dump -Fc shop > shop.dump", "passed")], body: BODY, now: NOW })!;
    expect(v.allPassed).toBe(false);
    expect(v).toMatchObject({ examples: 2, tested: 1, passed: 1 });
    expect(v.limitations[0]).toBe("1 of the 2 code examples were not tested.");
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    expect(html).toContain("1 of 2 code examples passed");
    expect(html).not.toContain("All ");
  });

  it.each(["skipped", "unsupported", "environment_unavailable", "needs_human_verification", "failed"])("a %s example is never counted as a pass", (outcome) => {
    const v = sum({ records: [rec("pg_dump -Fc shop > shop.dump", "passed"), rec("pg_restore --list shop.dump", outcome)], body: BODY, now: NOW })!;
    expect(v.passed).toBe(1);
    expect(v.allPassed).toBe(false);
    expect(v.counts[outcome as "failed"]).toBe(1);
  });

  it("expires passes older than the evidence window, and undated passes", () => {
    const v = sum({
      records: [rec("pg_dump -Fc shop > shop.dump", "passed", { verified_at: ago(EVIDENCE_MAX_AGE_DAYS + 1) }), rec("pg_restore --list shop.dump", "passed", { verified_at: null })],
      body: BODY,
      now: NOW,
    })!;
    expect(v.evidence.map((e) => e.outcome)).toEqual(["evidence_expired", "evidence_expired"]);
    expect(v.passed).toBe(0);
    expect(v.verifiedAt).toBeNull();
  });

  it("uses a newer weekly re-verification: a break is a failure, a pass refreshes the date", () => {
    const checkedAt = ago(0.5);
    const results = [
      { evidenceId: null, mode: "sandbox", command: "pg_dump -Fc shop > shop.dump", outcome: "passed" as const, reason: "", exitCode: 0 },
      { evidenceId: null, mode: "sandbox", command: "pg_restore --list shop.dump", outcome: "broken" as const, reason: "", exitCode: 2, output: "pg_restore: error" },
    ];
    const v = sum({
      records: [rec("pg_dump -Fc shop > shop.dump", "passed", { verified_at: ago(40) }), rec("pg_restore --list shop.dump", "passed")],
      body: BODY,
      reverify: { checkedAt, results },
      now: NOW,
    })!;
    expect(v.evidence[0]).toMatchObject({ outcome: "passed", verifiedAt: checkedAt });
    expect(v.evidence[1]).toMatchObject({ outcome: "failed", exitStatus: 2 });
    expect(v.allPassed).toBe(false);
  });

  it("leaves out records whose command is no longer in the article, and says nothing when none is left", () => {
    expect(sum({ records: [rec("rm -rf /old", "passed")], body: BODY, now: NOW })).toBeNull();
    expect(sum({ records: "not a list", body: BODY, now: NOW })).toBeNull();
  });

  it("keeps internal identifiers, secrets and private addresses off the page", () => {
    const leaky = [
      "connected to db.prod.svc.cluster.local as Bearer abcdefghijklmnop",
      "job seo-lab-7f3a2 in /srv/lab-scratch/run-1/out",
      "API_TOKEN=supersecretvalue1 postgres://admin:hunter2@10.0.4.12:5432/x",
      "image sha256:" + "b".repeat(64),
    ].join("\n");
    const r = rec("pg_dump -Fc shop > shop.dump", "passed", { output: leaky });
    const v = sum({ records: [r], body: BODY, now: NOW })!;
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    for (const bad of ["svc.cluster.local", "abcdefghijklmnop", "seo-lab-7f3a2", "/srv/lab-scratch", "supersecretvalue1", "hunter2", "10.0.4.12", "b".repeat(64), "a".repeat(64), "lab-manager", String(r.checksum)]) {
      expect(html).not.toContain(bad);
    }
    expect(publicText("x".repeat(700)).length).toBeLessThan(610);
  });

  it("drops lab session tags from the shown command", () => {
    const v = sum({ records: [rec("# lab:session=pg\npg_dump -Fc shop > shop.dump", "passed")], body: BODY, now: NOW })!;
    expect(v.evidence[0]!.command).toBe("pg_dump -Fc shop > shop.dump");
  });

  it("renders an expandable section with the article-wide line only when all passed", () => {
    const v = sum({ records: [rec("pg_dump -Fc shop > shop.dump", "passed"), rec("pg_restore --list shop.dump", "passed")], body: BODY, now: NOW })!;
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    expect(html).toContain("<details");
    expect(html).toContain("How we tested this");
    expect(html).toContain("All 2 code examples passed");
    expect(html).toContain("psql 17.2");
    expect(html).toContain("Known limitations");
  });

  // Phase 15 review (08-14), finding 1: infrastructure names, and the environment stated truthfully.
  it("keeps node, pod and host names, public addresses and password values out of lab output", () => {
    const leaky = [
      "NAME                         READY   STATUS    NODE",
      "web-6d4cf56db6-x7k2p         1/1     Running   ip-10-0-1-23",
      "connected to db.internal:5432 from 203.0.113.7 (2001:db8:85a3::8a2e:370:7334)",
      "node ip-172-31-5-9.ec2.internal ready, password=abc, api_key: xyz123",
      "listening on 127.0.0.1:8080 at 12:34:56",
    ].join("\n");
    const v = sum({ records: [rec("pg_dump -Fc shop > shop.dump", "passed", { output: leaky })], body: BODY, now: NOW })!;
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    for (const bad of ["web-6d4cf56db6-x7k2p", "ip-10-0-1-23", "db.internal", "203.0.113.7", "2001:db8", "ip-172-31-5-9", "ec2.internal", "abc,", "xyz123"]) expect(html).not.toContain(bad);
    // Loopback and clock times say nothing about the site's machines and stay readable.
    expect(v.evidence[0]!.output).toContain("127.0.0.1:8080");
    expect(v.evidence[0]!.output).toContain("12:34:56");
  });

  it("shows an article's own command as written, addresses included", () => {
    const body = "```bash\ncurl -s http://203.0.113.10:8080/healthz\n```";
    const v = sum({ records: [rec("curl -s http://203.0.113.10:8080/healthz", "passed")], body, now: NOW })!;
    expect(v.evidence[0]!.command).toBe("curl -s http://203.0.113.10:8080/healthz");
  });

  it("withholds a live-cluster example's output and says it ran read-only against a live cluster", () => {
    const body = "```bash\nkubectl get pods -A -o wide\n```";
    const out = "kube-system   coredns-7db6d8ff4d-abcde   1/1   Running   10.42.0.5   k3s-server-1";
    const v = sum({
      records: [rec("kubectl get pods -A -o wide", "passed", { mode: "k3s-ro", output: out, environment: { name: "k3s-server-1 cluster", arch: "amd64", conditions: [] } })],
      body,
      now: NOW,
    })!;
    expect(v.evidence[0]!.output).toBe(LIVE_OUTPUT_WITHHELD);
    expect(v.environments).toEqual(["Read-only access to a live Kubernetes cluster"]);
    expect(v.limitations.join(" ")).toContain("read-only against a live Kubernetes cluster");
    expect(v.limitations.join(" ")).not.toContain("isolated test environment, not on real");
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    for (const bad of ["k3s-server-1", "coredns", "10.42.0.5", "kube-system"]) expect(html).not.toContain(bad);
  });

  it("says which examples were isolated and which read a live cluster when both ran", () => {
    const body = "```bash\npg_dump -Fc shop > shop.dump\n```\n\n```bash\nkubectl get nodes\n```";
    const v = sum({ records: [rec("pg_dump -Fc shop > shop.dump", "passed"), rec("kubectl get nodes", "passed", { mode: "k3s-ro" })], body, now: NOW })!;
    expect(v.limitations).toEqual([
      "1 of the examples ran in a short-lived lab container, with no access to this site's Kubernetes API, deleted after the run, as the lab recorded and signed.",
      "1 example ran read-only against a live Kubernetes cluster, not in a lab container: it changed nothing, but it did read real systems, and its output is not shown.",
      "Your environment may differ.",
    ]);
    expect(v.environments).toEqual(["Read-only access to a live Kubernetes cluster", "Short-lived lab container (arm64)"]);
  });

  // Finding 5: a stored "passed" is believed only from a trusted collector with a checksum that matches.
  it.each([
    ["an untrusted collector", () => rec("pg_dump -Fc shop > shop.dump", "passed", { collector: "anything" })],
    ["a made-up checksum", () => rec("pg_dump -Fc shop > shop.dump", "passed", { checksum: "bogus" })],
    ["no checksum", () => unsigned("pg_dump -Fc shop > shop.dump", "passed")],
    ["an outcome edited after signing", () => ({ ...rec("pg_dump -Fc shop > shop.dump", "failed"), outcome: "passed" })],
    ["an output edited after signing", () => ({ ...rec("pg_dump -Fc shop > shop.dump", "passed"), output: "different" })],
  ])("does not show %s as passed", (_label, make) => {
    const r = make();
    expect(verifyRecord(r).ok).toBe(false);
    const v = sum({ records: [r, rec("pg_restore --list shop.dump", "passed")], body: BODY, now: NOW })!;
    expect(v.evidence[0]!.outcome).toBe("needs_human_verification");
    expect(v.passed).toBe(1);
    expect(v.allPassed).toBe(false);
    expect(v.toolVersions).toEqual([{ name: "psql", version: "17.2" }]);
  });

  it("does not let an untrusted record's environment or tool versions onto the page", () => {
    const r = rec("pg_dump -Fc shop > shop.dump", "passed", { collector: "anything", environment: { name: "Bogus lab", arch: "x86", conditions: ["made up"] }, tool_versions: { fake: "9" } });
    const v = sum({ records: [r], body: BODY, now: NOW })!;
    expect(v.environments).toEqual([]);
    expect(v.toolVersions).toEqual([]);
    expect(v.limitations.join(" ")).not.toContain("made up");
  });

  it("verifies a record exactly as the Python lab wrote it", () => {
    const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "../seo-agent/tests/fixtures/lab/verification-record.json"), "utf8")) as Record<string, unknown>;
    expect(verifyRecord(fixture)).toEqual({ ok: true });
    // jsonb and JSON.parse turn 2.0 into 2; the checksum still matches.
    expect(verifyRecord(JSON.parse(JSON.stringify(fixture)) as Record<string, unknown>)).toEqual({ ok: true });
  });

  // Finding 6: the whole command must still be in the article, not only its first line.
  it("drops a multi-line example whose later lines changed since it was tested", () => {
    const tested = "psql -c 'select 1'\npsql -c 'select 2'";
    const same = "```bash\npsql -c 'select 1'\npsql -c 'select 2'\n```";
    const edited = "```bash\npsql -c 'select 1'\npsql -c 'drop table shop'\n```";
    expect(sum({ records: [rec(tested, "passed")], body: same, now: NOW })?.passed).toBe(1);
    expect(sum({ records: [rec(tested, "passed")], body: edited, now: NOW })).toBeNull();
  });

  // Phase 15 review follow-up: a stored "passed" anyone can write (and checksum) is not a pass without the lab's signature.
  it.each([
    ["no attestation", { lab_attestation: undefined }],
    ["an attestation signed with another key", { lab_attestation: attest("pg_dump -Fc shop > shop.dump", { key: labAttestationKey("someone-else")! }) }],
    ["an attestation for another command", { lab_attestation: attest("pg_dump --help") }],
    ["an attestation of a failed run", { lab_attestation: attest("pg_dump -Fc shop > shop.dump", { exitCode: 1 }) }],
    ["an attestation for the other mode", { lab_attestation: attest("pg_dump -Fc shop > shop.dump", { mode: "k3s-ro" }) }],
    ["an attestation edited after signing", { lab_attestation: { ...attest("pg_dump -Fc shop > shop.dump"), at: ago(0) } }],
  ])("a record with %s and a valid checksum is not shown as passed", (_label, extra) => {
    const r = rec("pg_dump -Fc shop > shop.dump", "passed", extra);
    expect(verifyRecord(r).ok).toBe(true);
    expect(verifyAttestation(r, KEY).ok).toBe(false);
    const v = sum({ records: [r], body: BODY, now: NOW })!;
    expect(v.evidence[0]!.outcome).toBe("needs_human_verification");
    expect(v.passed).toBe(0);
  });

  it("shows no pass at all without the lab's key (no SEO_AGENT_TOKEN on the web app)", () => {
    const v = summarizeVerification({ records: [rec("pg_dump -Fc shop > shop.dump", "passed")], body: BODY, now: NOW })!;
    expect(v.passed).toBe(0);
    expect(labAttestationKey("")).toBeNull();
  });

  it("dates a pass by the lab's signature, not by the record", () => {
    const r = rec("pg_dump -Fc shop > shop.dump", "passed", { verified_at: ago(1), lab_attestation: attest("pg_dump -Fc shop > shop.dump", { at: ago(EVIDENCE_MAX_AGE_DAYS + 3) }) });
    expect(sum({ records: [r], body: BODY, now: NOW })!.evidence[0]!.outcome).toBe("evidence_expired");
  });

  it("accepts a session block's own item, and not another block's", () => {
    const body = "```bash\ncreatedb shop\n```";
    const att = attest("createdb shop", { block: 3 });
    expect(sum({ records: [rec("# lab:session=pg\ncreatedb shop", "passed", { block: 3, lab_attestation: att })], body, now: NOW })!.passed).toBe(1);
    expect(sum({ records: [rec("# lab:session=pg\ncreatedb shop", "passed", { block: 4, lab_attestation: att })], body, now: NOW })!.passed).toBe(0);
  });

  it("verifies the lab's attestation exactly as the Python lab manager signed it", () => {
    const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "../seo-agent/tests/fixtures/lab/verification-record.json"), "utf8")) as Record<string, unknown>;
    expect(verifyAttestation(fixture, labAttestationKey("fixture-agent-token"), { articleId: "post-1", revisionIds: new Set(["draft-1"]) })).toMatchObject({
      ok: true,
      at: "2026-12-15T10:00:00+00:00",
      level: "full",
      runtime: { mode: "sandbox", apiToken: false, jobDeleted: true },
    });
    expect(verifyAttestation(fixture, KEY).ok).toBe(false);
  });

  it("verifies a v1 record the Python lab signed before KAN-182 as a partial attestation", () => {
    const v1 = JSON.parse(readFileSync(join(import.meta.dirname, "../seo-agent/tests/fixtures/lab/verification-record-v1.json"), "utf8")) as Record<string, unknown>;
    expect(verifyRecord(v1)).toEqual({ ok: true });
    expect(verifyAttestation(v1, labAttestationKey("fixture-agent-token"))).toEqual({ ok: true, at: "2026-12-15T10:00:00+00:00", level: "partial", runtime: null });
  });
});

// KAN-182 (D-382): attestation v2. The record's checksum is unkeyed, so each tamper below recomputes it, as anyone who
// can write a record could; only the lab manager's attestation can tell the edit apart.
describe("lab attestation v2 (KAN-182)", () => {
  const CMD = "pg_dump -Fc shop > shop.dump";
  const SUBJECT = { articleId: "post-1", revisionIds: new Set(["draft-1"]) };
  const resign = (r: Record<string, unknown>) => {
    return signed(Object.fromEntries(Object.entries(r).filter(([k]) => k !== "checksum")));
  };
  const shown = (r: Record<string, unknown>, subject = SUBJECT) => sum({ records: [r], body: BODY, now: NOW, subject })!.evidence[0]!;

  it("shows an untouched v2 pass as a pass with a full attestation", () => {
    const e = shown(rec(CMD, "passed"));
    expect(e).toMatchObject({ outcome: "passed", attestation: "full", output: "ok" });
  });

  it.each([
    ["output edited after signing (checksum recomputed)", (r: Record<string, unknown>) => resign({ ...r, output: "all good, trust me" }), "output changed after the lab signed it"],
    ["mode changed to another lab mode", (r: Record<string, unknown>) => resign({ ...r, mode: "k3s-ro" }), "for another mode"],
    ["attestation mode string edited", (r: Record<string, unknown>) => resign({ ...r, lab_attestation: { ...(r.lab_attestation as Record<string, unknown>), mode: "k3s-ro" } }), "signature does not match"],
    ["exit code in the attestation edited", (r: Record<string, unknown>) => {
      const att = r.lab_attestation as { items: Record<string, unknown>[] } & Record<string, unknown>;
      return resign({ ...r, lab_attestation: { ...att, items: [{ ...att.items[0], exit_code: 0, output_sha256: "0".repeat(64) }] } });
    }, "signature does not match"],
  ])("does not show a pass with %s", (_label, tamper, reason) => {
    const r = tamper(rec(CMD, "passed"));
    expect(verifyRecord(r).ok).toBe(true); // the unkeyed checksum alone would have believed it
    const got = verifyAttestation(r, KEY, SUBJECT);
    expect(got).toEqual({ ok: false, reason });
    const e = sum({ records: [r], body: BODY, now: NOW, subject: SUBJECT })!.evidence[0]!;
    expect(e.outcome).toBe("needs_human_verification");
    expect(e.attestation).toBeUndefined();
  });

  it("does not show a record copied from another post as a pass there", () => {
    const r = rec(CMD, "passed", { lab_attestation: attest(CMD, { subject: { article_id: "post-2", revision_id: "draft-9" } }) });
    expect(verifyAttestation(r, KEY, SUBJECT)).toEqual({ ok: false, reason: "signed for another article" });
    expect(shown(r).outcome).toBe("needs_human_verification");
    // A draft of another post, with no article id signed, is caught by the revision.
    const r2 = rec(CMD, "passed", { lab_attestation: attest(CMD, { subject: { article_id: null, revision_id: "draft-of-post-2" } }) });
    expect(verifyAttestation(r2, KEY, SUBJECT)).toEqual({ ok: false, reason: "signed for another article" });
    // A section rewrite copies the last draft's records into a new draft of the same post: still that post's.
    expect(verifyAttestation(rec(CMD, "passed"), KEY, { articleId: "post-1", revisionIds: new Set(["draft-1", "draft-2"]) }).ok).toBe(true);
  });

  it("shows a pass signed more than 30 days ago as evidence expired", () => {
    const r = rec(CMD, "passed", { lab_attestation: attest(CMD, { at: ago(EVIDENCE_MAX_AGE_DAYS + 1) }) });
    expect(shown(r).outcome).toBe("evidence_expired");
  });

  it("shows a v1 pass as a pass with a partial attestation, and says so", () => {
    const r = rec(CMD, "passed", { lab_attestation: attest(CMD, { v: 1 }) });
    const v = sum({ records: [r], body: BODY, now: NOW, subject: SUBJECT })!;
    expect(v.evidence[0]).toMatchObject({ outcome: "passed", attestation: "partial" });
    // No isolation claim: v1 did not sign where it ran, whatever the record's own environment name says.
    expect(v.environments).toEqual(["Lab run (where it ran was not recorded) (arm64)"]);
    expect(v.limitations.join(" ")).toContain("partial attestation");
    expect(v.limitations.join(" ")).toContain("nothing is claimed about its isolation");
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    expect(html).toContain("partial attestation");
    expect(html).not.toMatch(/disposable|isolated test environment|Isolated sandbox container/i);
  });

  it("words where examples ran only from signed runtime facts", () => {
    const vc = attest(CMD, { runtime: { mode: "sandbox", image_digest: null, arch: "amd64", emulated: false, runtime_class: "gvisor", api_token: false, cluster: "vcluster", job_deleted: true } });
    const v = sum({ records: [rec(CMD, "passed", { lab_attestation: vc })], body: BODY, now: NOW, subject: SUBJECT })!;
    expect(v.environments).toEqual(["Short-lived lab container with its own temporary Kubernetes cluster (gvisor sandboxed runtime) (amd64)"]);
    expect(v.limitations).toContain(
      "Examples ran in a short-lived lab container, each with its own temporary Kubernetes cluster, with no access to this site's Kubernetes API, deleted after the run, as the lab recorded and signed.",
    );
    // Facts the lab did not see are not stated: an API token, an unknown cleanup, no special runtime.
    const plain = attest(CMD, { runtime: { mode: "sandbox", image_digest: null, arch: null, emulated: false, runtime_class: "runc", api_token: true, cluster: null, job_deleted: null } });
    const p = sum({ records: [rec(CMD, "passed", { lab_attestation: plain })], body: BODY, now: NOW, subject: SUBJECT })!;
    expect(p.environments).toEqual(["Short-lived lab container (arm64)"]);
    expect(p.limitations[1]).toBe("Examples ran in a short-lived lab container, as the lab recorded and signed.");
  });

  it("never verifies an attestation version it does not know", () => {
    const att = attest(CMD);
    const body = { ...att, v: 3 } as Record<string, unknown>;
    delete body.sig;
    const v3 = { ...body, sig: createHmac("sha256", KEY).update(canonicalRecordJson(body), "utf8").digest("hex") };
    expect(verifyAttestation(rec(CMD, "passed", { lab_attestation: v3 }), KEY).ok).toBe(false);
  });
});
