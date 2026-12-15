import { afterEach, describe, expect, it } from "vitest";
import { recordRequestSample, requestLoad, requestStatsSpanProcessor, resetRequestStats } from "@/lib/request-stats";

const span = (name: string, attributes: Record<string, unknown>, ms: number, traceId = "t1") => ({
  name,
  attributes,
  duration: [Math.floor(ms / 1000), (ms % 1000) * 1e6] as [number, number],
  spanContext: () => ({ traceId }),
});

afterEach(() => resetRequestStats());

describe("request load on this server", () => {
  it("records each finished request with its route, kind and the time it waited on other services", () => {
    requestStatsSpanProcessor.onEnd(span("fetch POST litellm", {}, 400, "a"));
    requestStatsSpanProcessor.onEnd(span("GET /admin", { "next.span_type": "BaseServer.handleRequest", "http.method": "GET", "next.route": "/admin/posts", "http.status_code": 200, "next.rsc": true }, 900, "a"));
    requestStatsSpanProcessor.onEnd(span("GET /admin", { "next.span_type": "BaseServer.handleRequest", "http.method": "GET", "next.route": "/admin/posts", "http.status_code": 200 }, 300, "b"));
    const load = requestLoad(15);
    expect(load.requests).toBe(2);
    const nav = load.routes.find((r) => r.kind === "navigation")!;
    expect(nav).toMatchObject({ route: "/admin/posts", count: 1, avgOutboundMs: 400 });
    expect(nav.avgMs).toBeCloseTo(900);
    expect(load.routes[0]).toBe(nav);
  });

  it("skips health probes and requests the proxy answered", () => {
    requestStatsSpanProcessor.onEnd(span("GET", { "next.span_type": "BaseServer.handleRequest", "http.method": "GET", "http.target": "/api/health" }, 5));
    requestStatsSpanProcessor.onEnd(span("GET", { "next.span_type": "BaseServer.handleRequest", "http.method": "GET", "next.bubble": true }, 5));
    expect(requestLoad(15).requests).toBe(0);
  });

  it("groups by route, heaviest total first, with p95 and the most queries", () => {
    const now = Date.now();
    for (let i = 0; i < 20; i++) recordRequestSample({ at: now, method: "GET", route: "/admin/calendar/discovery", status: 200, ms: 100 + i * 10, rsc: false, queries: i, outbound: 0, outboundMs: 0 });
    recordRequestSample({ at: now, method: "GET", route: "/", status: 200, ms: 50, rsc: false, queries: 2, outbound: 0, outboundMs: 0 });
    recordRequestSample({ at: now - 30 * 60_000, method: "GET", route: "/old", status: 200, ms: 9999, rsc: false, queries: 0, outbound: 0, outboundMs: 0 });
    const load = requestLoad(15, now);
    expect(load.routes.map((r) => r.route)).toEqual(["/admin/calendar/discovery", "/"]);
    expect(load.routes[0]).toMatchObject({ count: 20, maxQueries: 19, p95Ms: 290, maxMs: 290 });
    expect(load.queries).toBe(192);
  });
});
