import { describe, expect, it, vi } from "vitest";
import { context, trace, TraceFlags, type SpanContext } from "@opentelemetry/api";
import { fetchInstrumentationConfig, outboundHost, outboundSpanNames, requestSampler } from "@/lib/tracing-config";
import { loggedPath } from "@/lib/request-log";

vi.mock("server-only", () => ({}));

const SAMPLED = 2;
const NOT_RECORD = 0;
const parent = (flags: number, isRemote: boolean): SpanContext => ({ traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7", traceFlags: flags, isRemote });
const decide = (attributes: Record<string, unknown>, ctx = context.active()) => requestSampler.shouldSample(ctx, "t", "GET", 1, attributes as never).decision;

describe("request sampler", () => {
  it("drops health probes and traces everything else", () => {
    expect(decide({ "http.target": "/api/health" })).toBe(NOT_RECORD);
    expect(decide({ "http.target": "/api/health?x=1" })).toBe(NOT_RECORD);
    expect(decide({ "http.target": "/api/healthz" })).toBe(SAMPLED);
    expect(decide({ "http.target": "/blog/hello" })).toBe(SAMPLED);
    expect(decide({})).toBe(SAMPLED); // background jobs, startup
  });

  it("follows a local parent but never lets a remote traceparent switch tracing off", () => {
    const local = (flags: number) => trace.setSpanContext(context.active(), parent(flags, false));
    expect(decide({}, local(TraceFlags.NONE))).toBe(NOT_RECORD);
    expect(decide({}, local(TraceFlags.SAMPLED))).toBe(SAMPLED);
    const remote = trace.setSpanContext(context.active(), parent(TraceFlags.NONE, true));
    expect(decide({ "http.target": "/blog/hello" }, remote)).toBe(SAMPLED);
  });
});

describe("outgoing call spans", () => {
  const rename = (name: string) => {
    const span = { name, updateName(n: string) { this.name = n; } };
    outboundSpanNames.onStart(span);
    return span.name;
  };

  it("keeps only the method and host, without object keys, queries or the R2 account", () => {
    expect(rename("http GET https://a5f17e1bb4331919a2c03c1798ab055b.r2.cloudflarestorage.com/jithendar/www/media/images/2026/11/x.jpg?x-id=GetObject")).toBe(
      "http GET r2.cloudflarestorage.com",
    );
    expect(rename("fetch POST https://api.indexnow.org/indexnow?url=https://jithendar.com/x")).toBe("fetch POST api.indexnow.org");
    expect(rename(`fetch GET data:application/octet-stream;base64,${"A".repeat(5000)}`)).toBe("fetch GET data");
    expect(rename("GET /blog/[slug]")).toBe("GET /blog/[slug]");
    expect(outboundHost("not a url")).toBe("unknown");
  });

  it("propagates trace context to the practice executor only", () => {
    expect(fetchInstrumentationConfig({ PRACTICE_EXECUTOR_URL: "http://practice-executor.jithendar/" })).toMatchObject({
      propagateContextUrls: ["http://practice-executor.jithendar/"],
      resourceNameTemplate: "{http.host}",
    });
    expect(fetchInstrumentationConfig({}).propagateContextUrls).toEqual([]);
    expect(fetchInstrumentationConfig({}).ignoreUrls[0]!.test("data:application/wasm;base64,AAAA")).toBe(true);
  });
});

describe("access log paths", () => {
  it("removes secrets carried in path segments", () => {
    expect(loggedPath("/api/auth/reset-password/AbC123_token-xyz")).toBe("/api/auth/reset-password/:token");
    expect(loggedPath("/preview/abcdefghijklmnopqrstuvwx")).toBe("/preview/:token");
    expect(loggedPath("/invoice/kJ8sQ2xYb7Lr0PzVn4TqWm1Ue9Ac3Df6Gh5Ij8Kl2Mo/pdf")).toBe("/invoice/:token/pdf");
    expect(loggedPath("/blog/reset-password")).toBe("/blog/reset-password");
    expect(loggedPath("/api/auth/get-session")).toBe("/api/auth/get-session");
  });
});

// D-147: a generation job is one trace. The web app hands its trace context to the cluster's own services (the SEO
// agent, LiteLLM), never to third parties, and the agent client adds it to every call (its address may come from the
// admin's saved endpoint, which the fetch instrumentation cannot know).
describe("trace context for generation jobs (D-147)", () => {
  it("goes to the SEO agent and LiteLLM as well as the practice executor", () => {
    expect(fetchInstrumentationConfig({ SEO_AGENT_URL: "http://seo-agent.jithendar:8080/", LITELLM_BASE_URL: "http://litellm.rag.svc.cluster.local:4000/v1", PRACTICE_EXECUTOR_URL: "not a url" }).propagateContextUrls).toEqual([
      "http://seo-agent.jithendar:8080/",
      "http://litellm.rag.svc.cluster.local:4000/v1/",
    ]);
  });

  it("is sent with a flow kickoff, so the run (in its own pod) continues the request's trace", async () => {
    const { propagation, ROOT_CONTEXT } = await import("@opentelemetry/api");
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const spanId = "00f067aa0ba902b7";
    const active = trace.setSpanContext(ROOT_CONTEXT, { traceId, spanId, traceFlags: 1 });
    // A minimal context manager and W3C propagator (the SDK's are not test dependencies).
    context.setGlobalContextManager({ active: () => active, with: (_c, fn, thisArg, ...args) => fn.call(thisArg, ...args), bind: (_c, target) => target, enable() { return this; }, disable() { return this; } });
    propagation.setGlobalPropagator({
      inject: (c, carrier, setter) => {
        const sc = trace.getSpanContext(c);
        if (sc) setter.set(carrier, "traceparent", `00-${sc.traceId}-${sc.spanId}-01`);
      },
      extract: (c) => c,
      fields: () => ["traceparent"],
    });
    try {
      const seen: { url: string; headers: Headers }[] = [];
      const fetchImpl = (async (url: string, init: RequestInit = {}) => {
        seen.push({ url: String(url), headers: new Headers(init.headers) });
        if (String(url).endsWith("/healthz")) return Response.json({ ok: true, version: "1.0.0" });
        return Response.json({ run_id: "run-1", status: "queued", existing: false }, { status: 202 });
      }) as unknown as typeof fetch;
      const { kickoff } = await import("@/lib/seo-agent/client");
      const env = { SEO_AGENT_URL: "http://seo-agent.test:8080", SEO_AGENT_TOKEN: "t".repeat(40), SEO_ORCHESTRATOR: "crewai" };
      await kickoff("image_generation_flow", { job_id: "j" }, {}, { env, fetchImpl });
      const call = seen.find((s) => s.url.endsWith("/flows/image_generation_flow/kickoff"))!;
      expect(call.headers.get("traceparent")).toBe(`00-${traceId}-${spanId}-01`);
    } finally {
      context.disable();
      propagation.disable();
    }
  });
});
