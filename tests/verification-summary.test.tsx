import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { countRunnableExamples, publicText, summarizeVerification, EVIDENCE_MAX_AGE_DAYS } = await import("@/lib/editorial/verification-summary");
const { HowWeTested } = await import("@/components/HowWeTested");

// Phase 10 (D-349): the reader's "How we tested this" section, from the lab's verification records.
const NOW = new Date("2026-12-16T00:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const rec = (command: string, outcome: string, extra: Record<string, unknown> = {}) => ({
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
  checksum: "f".repeat(64),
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
    const v = summarizeVerification({ records: [rec("pg_dump -Fc shop > shop.dump", "passed"), rec("pg_restore --list shop.dump", "passed")], body: BODY, now: NOW })!;
    expect(v.allPassed).toBe(true);
    expect(v).toMatchObject({ examples: 2, tested: 2, passed: 2 });
    expect(v.toolVersions).toEqual([{ name: "psql", version: "17.2" }]);
    expect(v.environments).toEqual(["Isolated sandbox container (arm64)"]);
  });

  it("does not make an article-wide claim when only some examples were tested", () => {
    const v = summarizeVerification({ records: [rec("pg_dump -Fc shop > shop.dump", "passed")], body: BODY, now: NOW })!;
    expect(v.allPassed).toBe(false);
    expect(v).toMatchObject({ examples: 2, tested: 1, passed: 1 });
    expect(v.limitations[0]).toBe("1 of the 2 code examples were not tested.");
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    expect(html).toContain("1 of 2 code examples passed");
    expect(html).not.toContain("All ");
  });

  it.each(["skipped", "unsupported", "environment_unavailable", "needs_human_verification", "failed"])("a %s example is never counted as a pass", (outcome) => {
    const v = summarizeVerification({ records: [rec("pg_dump -Fc shop > shop.dump", "passed"), rec("pg_restore --list shop.dump", outcome)], body: BODY, now: NOW })!;
    expect(v.passed).toBe(1);
    expect(v.allPassed).toBe(false);
    expect(v.counts[outcome as "failed"]).toBe(1);
  });

  it("expires passes older than the evidence window, and undated passes", () => {
    const v = summarizeVerification({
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
    const v = summarizeVerification({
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
    expect(summarizeVerification({ records: [rec("rm -rf /old", "passed")], body: BODY, now: NOW })).toBeNull();
    expect(summarizeVerification({ records: "not a list", body: BODY, now: NOW })).toBeNull();
  });

  it("keeps internal identifiers, secrets and private addresses off the page", () => {
    const leaky = [
      "connected to db.prod.svc.cluster.local as Bearer abcdefghijklmnop",
      "job seo-lab-7f3a2 in /srv/lab-scratch/run-1/out",
      "API_TOKEN=supersecretvalue1 postgres://admin:hunter2@10.0.4.12:5432/x",
      "image sha256:" + "b".repeat(64),
    ].join("\n");
    const v = summarizeVerification({ records: [rec("pg_dump -Fc shop > shop.dump", "passed", { output: leaky })], body: BODY, now: NOW })!;
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    for (const bad of ["svc.cluster.local", "abcdefghijklmnop", "seo-lab-7f3a2", "/srv/lab-scratch", "supersecretvalue1", "hunter2", "10.0.4.12", "b".repeat(64), "a".repeat(64), "lab-manager", "f".repeat(64)]) {
      expect(html).not.toContain(bad);
    }
    expect(publicText("x".repeat(700)).length).toBeLessThan(610);
  });

  it("drops lab session tags from the shown command", () => {
    const v = summarizeVerification({ records: [rec("# lab:session=pg\npg_dump -Fc shop > shop.dump", "passed")], body: BODY, now: NOW })!;
    expect(v.evidence[0]!.command).toBe("pg_dump -Fc shop > shop.dump");
  });

  it("renders an expandable section with the article-wide line only when all passed", () => {
    const v = summarizeVerification({ records: [rec("pg_dump -Fc shop > shop.dump", "passed"), rec("pg_restore --list shop.dump", "passed")], body: BODY, now: NOW })!;
    const html = renderToStaticMarkup(<HowWeTested v={v} />);
    expect(html).toContain("<details");
    expect(html).toContain("How we tested this");
    expect(html).toContain("All 2 code examples passed");
    expect(html).toContain("psql 17.2");
    expect(html).toContain("Known limitations");
  });
});
