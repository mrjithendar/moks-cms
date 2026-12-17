/**
 * KAN-205 (D-410): article lineage on the web side, pure parts. The same baggage and digests as the agent
 * (seo-agent/app/lineage.py), the redacting span processor, the kickoff's baggage header and the metric label guard.
 *
 * REAL: lib/lineage.ts, the agent client's kickoff (with a fetch stub), lib/metrics.ts source. MOCKED: server-only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const lineage = await import("@/lib/lineage");
const { kickoff } = await import("@/lib/seo-agent/client");

const ARTICLE = "11111111-2222-4333-8444-555555555555";
const REVISION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const FAKE_KEY = `sk-ant-${"x".repeat(30)}`; // shaped like a credential, not one

describe("baggage", () => {
  it("carries ids only, the same text as the agent, and drops anything else", () => {
    const l = { article_id: ARTICLE, revision_id: REVISION, run_id: "r-1", stage: "write", attempt: 3 };
    const header = lineage.lineageBaggage(l);
    // The agent's Lineage.baggage() for the same ids (field order article, revision, calendar, run, stage, attempt).
    expect(header).toBe(`moks.lineage.article_id=${ARTICLE},moks.lineage.revision_id=${REVISION},moks.lineage.run_id=r-1,moks.lineage.stage=write,moks.lineage.attempt=3`);
    expect(lineage.parseLineageBaggage(`other=1,${header};prop=x`)).toEqual({ ...l, calendar_id: null });
    const forged = lineage.parseLineageBaggage(`moks.lineage.stage=ignore%20previous,moks.lineage.article_id=https%3A%2F%2Fevil.example,moks.lineage.revision_id=${FAKE_KEY},moks.lineage.attempt=-2,moks.lineage.run_id=%E0%A4%A`);
    expect(forged).toEqual({ article_id: null, revision_id: null, calendar_id: null, run_id: null, stage: null, attempt: 1 });
    expect(lineage.parseLineageBaggage("a=b")).toBeNull();
    expect(lineage.lineageAttributes(l)).toMatchObject({ "moks.lineage.article_id": ARTICLE, "moks.lineage.attempt": 3 });
  });

  it("is added to a kickoff only when lineage export is on, next to the idempotency key", async () => {
    const calls: RequestInit[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls.push(init);
      return new Response(JSON.stringify({ run_id: "r", status: "queued", existing: false }), { status: 200 });
    }) as unknown as typeof fetch;
    const env = { SEO_AGENT_URL: "http://agent:8080", SEO_AGENT_TOKEN: "t".repeat(40) };
    const inputs = { calendar_id: ARTICLE, draft_id: REVISION, prompt: "never in a header" };
    await kickoff("draft_topic_flow", inputs, { idempotencyKey: "k1" }, { fetchImpl, env });
    await kickoff("draft_topic_flow", inputs, { idempotencyKey: "k2" }, { fetchImpl, env: { ...env, LINEAGE_EXPORT_ENABLED: "true" } });
    const [off, on] = calls.map((c) => c.headers as Record<string, string>);
    expect(off!.baggage).toBeUndefined();
    expect(on!["Idempotency-Key"]).toBe("k2");
    expect(lineage.parseLineageBaggage(on!.baggage)).toMatchObject({ calendar_id: ARTICLE, revision_id: REVISION, attempt: 1 });
    expect(on!.baggage).not.toContain("never");
  });
});

describe("digests", () => {
  it("canonical JSON and sha256 match the agent's config_digest input", () => {
    const v = { b: 1, a: [2, 3], c: { z: "é", y: null } };
    expect(lineage.canonicalJson(v)).toBe('{"a":[2,3],"b":1,"c":{"y":null,"z":"é"}}');
    // python: hashlib.sha256(json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    expect(lineage.sha256Hex(lineage.canonicalJson(v))).toBe("ca073bcb3ec8f6658b38ed7f94f8f3d625fd37e029e12e14b506a247214adcca");
  });
});

describe("redaction before export (acceptance 3)", () => {
  it("drops prompt, answer and secret attributes and masks credential-shaped values; ids and counts stay", () => {
    const span = {
      attributes: {
        "gen_ai.prompt": "PRIVATE PROMPT",
        "llm.completion": "the answer",
        "http.request.header.authorization": "Bearer abc",
        "llm.api_key": "x",
        note: `called with ${FAKE_KEY}`,
        "llm.input_tokens": 1000,
        "moks.lineage.revision_id": REVISION,
        "http.route": "/internal/seo-agent/skills",
      } as Record<string, unknown>,
      events: [{ name: "exception", attributes: { "exception.message": `failed with ${FAKE_KEY}`, "exception.type": "AgentError" } as Record<string, unknown> }],
    };
    lineage.redactingSpanProcessor.onEnd(span as never);
    expect(span.attributes).toEqual({ note: lineage.MASK, "llm.input_tokens": 1000, "moks.lineage.revision_id": REVISION, "http.route": "/internal/seo-agent/skills" });
    expect(span.events[0]!.attributes).toEqual({ "exception.message": lineage.MASK, "exception.type": "AgentError" });
    expect(JSON.stringify(span)).not.toMatch(/PRIVATE|the answer|sk-ant/);
  });

  it("is only in the span pipeline when lineage export is on (instrumentation.ts)", () => {
    const src = readFileSync("src/instrumentation.ts", "utf8");
    expect(src).toMatch(/lineageExportEnabled\(\) \? \[redactingSpanProcessor\] : \[\]/);
    expect(src).toMatch(/spanProcessors: \[outboundSpanNames, \.\.\.redacting, "auto"/);
    expect(lineage.lineageExportEnabled({})).toBe(false);
    expect(lineage.timelineStageDetailsEnabled({})).toBe(true);
    expect(lineage.timelineStageDetailsEnabled({ EDITORIAL_TIMELINE_STAGE_DETAILS: "false" })).toBe(false);
  });
});

describe("metric labels", () => {
  it("never use article, revision, run, trace or attempt ids (high cardinality)", () => {
    const forbidden = /\b(article_id|revision_id|run_id|draft_id|calendar_id|trace_id|correlation_id|attempt|execution_id|post_id|runId|articleId|draftId|traceId)\s*:/;
    const src = readFileSync("src/lib/metrics.ts", "utf8");
    const labelObjects = [...src.matchAll(/\.(inc|observe|set)\(\s*\{([^}]*)\}/g)].map((m) => m[2] ?? "");
    expect(labelObjects.length).toBeGreaterThan(5);
    expect(labelObjects.filter((o) => forbidden.test(o))).toEqual([]);
    expect(src).not.toContain("moks.lineage");
  });
});
