import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { GET as READY } from "@/app/api/ready/route";
import { isHealthProbe } from "@/lib/request-log";

afterEach(() => vi.unstubAllEnvs());

describe("/api/health", () => {
  it("returns ok without caching", async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ status: "ok", version: "dev" });
  });

  it("reports the build commit", async () => {
    vi.stubEnv("GIT_SHA", "abc123");
    expect((await GET().json()).version).toBe("abc123");
  });
});

describe("/api/ready (2026-12-15)", () => {
  it("is not ready until the start-up warm-up has run, unless the warm-up is off; probes are not logged", async () => {
    const before = READY();
    expect(before.status).toBe(503);
    expect(before.headers.get("cache-control")).toBe("no-store");
    expect(await before.json()).toEqual({ ready: false });
    vi.stubEnv("PAGE_WARMUP", "false");
    expect(READY().status).toBe(200);
    expect(isHealthProbe("/api/ready")).toBe(true);
    expect(isHealthProbe("/api/readiness")).toBe(false);
  });
});
