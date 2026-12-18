import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { LabSettings } from "@/lib/seo-agent/client";

vi.mock("server-only", () => ({}));
// KAN-197: the section also reads signed-evidence counts; this test has no database.
vi.mock("@/lib/lab/evidence-ingest", () => ({ evidenceSummary: async () => Promise.reject(new Error("no database in this test")) }));

/**
 * Settings → AI & SEO → Lab (D-266, KAN-108): the agent's GET /internal/lab/settings drawn read-only, each value with
 * where it is set. The client sends the agent token; the section shows the agent's answer or why there is none.
 */
const { labSettings } = await import("@/lib/seo-agent/client");
const { default: LabSection, LabOverview } = await import("@/app/admin/settings/sections/lab");
const areas = await import("@/lib/settings-areas");

const LAB: LabSettings = {
  configured: true,
  configmap: "seo-agent-config",
  tools: {
    source: "seo-agent/app/data/lab_tools.toml",
    base_commands: ["curl", "jq"],
    python_modules: ["requests"],
    items: [
      { name: "terraform", version: "1.17.3", install: "image", fallbacks: ["tofu"], compat: "drop-in", provides: ["terraform"] },
      { name: "java", version: "21.0.5", install: "cache", fallbacks: [], compat: "none", provides: ["java", "javac"] },
    ],
  },
  python_sets: { source: "seo-agent/lab/python-sets.toml", items: [{ name: "boto3", modules: ["boto3", "botocore"], commands: [] }] },
  npm_tools: { source: "seo-agent/lab/npm/npm-tools.toml", items: [{ name: "cdk", package: "aws-cdk 2.1150.0", commands: ["cdk"], modules: [] }] },
  cache: {
    url: "http://lab-tool-cache:8080",
    mirrors_setting: { key: "LAB_TOOL_CACHE_MIRRORS", where: "Deployment lab-tool-cache" },
    manifest: {
      updated: "2026-12-14T10:00:00Z",
      mirrors: ["npm", "pypi"],
      skipped: {},
      files: [
        { tool: "java", version: "21.0.5", arch: "amd64", sha256: "a".repeat(64), url: "https://x", in_r2: true, on_volume: true },
        { tool: "java", version: "21.0.5", arch: "arm64", sha256: "b".repeat(64), url: "https://y", in_r2: false, on_volume: false },
      ],
    },
    error: null,
  },
  emulators: {
    pool: {
      source: "seo-agent/app/execution/lab_pool.py",
      setting: "SEO_LAB_POOL_EMULATORS",
      items: [
        { name: "redpanda", service: "lab-pool-redpanda", enabled: true, demand: 1, fallback: { name: "kafka", service: "lab-pool-kafka", demand: 0 } },
        { name: "localstack", service: "lab-pool-localstack", enabled: false, demand: 0, fallback: null },
      ],
    },
    sidecars: { source: "seo-agent/app/data/lab_emulators.toml", setting: "SEO_LAB_EMULATORS", items: [{ name: "moto", about: "AWS mock", enabled: true, cpu: "250m", memory: "256Mi" }], error: null },
    demand: { tool_cache: 0, "lab-pool-redpanda": 1 },
  },
  settings: [
    { key: "SEO_LAB_JOB_TIMEOUT_SECONDS", label: "Job timeout (the command)", value: 60, unit: "s", set: true, where: "seo-agent-config", note: "5 to 180" },
    { key: "SEO_LAB_TOOL_CACHE_WAKE_SECONDS", label: "Tool cache wake", value: 0, unit: "s", set: false, where: "seo-agent-config", note: "" },
    { key: "", label: "BuildKit (image builds)", value: false, unit: "", set: null, where: "", note: "on when both are set" },
  ],
};

describe("Settings → AI & SEO → Lab", () => {
  it("is a section of AI & SEO for the SEO agent only", () => {
    const s = areas.SETTINGS_SECTIONS.find((x) => x.id === "lab")!;
    expect(s).toMatchObject({ category: "ai-seo", subgroup: "lab", module: "seo-agent" });
    expect(areas.settingsHref("lab")).toBe("/admin/settings/ai-seo/lab?section=lab");
  });

  it("asks the agent with its token", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("http://agent:8080/internal/lab/settings");
      expect((init!.headers as Record<string, string>).Authorization).toBe(`Bearer ${"t".repeat(40)}`);
      return new Response(JSON.stringify(LAB), { status: 200 });
    });
    const got = await labSettings({ fetchImpl: fetchImpl as unknown as typeof fetch, env: { SEO_AGENT_URL: "http://agent:8080", SEO_AGENT_TOKEN: "t".repeat(40) } });
    expect(got.tools.items).toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("draws every list with its source, and each setting with its value and where it is set", () => {
    const html = renderToStaticMarkup(<LabOverview lab={LAB} />);
    for (const text of ["seo-agent/app/data/lab_tools.toml", "seo-agent/lab/python-sets.toml", "seo-agent/lab/npm/npm-tools.toml", "SEO_LAB_POOL_EMULATORS", "SEO_LAB_EMULATORS", "LAB_TOOL_CACHE_MIRRORS"]) expect(html, text).toContain(text);
    expect(html).toContain("terraform");
    expect(html).toContain("tofu (drop-in)");
    expect(html).toContain("tool cache, when a command needs it");
    expect(html).toContain("java, javac");
    expect(html).toContain("aws-cdk 2.1150.0");
    expect(html).toContain("1 of 2 files on its volume, 1 copied to R2. Mirrors on: npm, pypi.");
    expect(html).toContain("kafka (0 waiting)");
    expect(html).toContain("lab-pool-redpanda 1");
    expect(html).toContain("60 s");
    expect(html).toContain("ConfigMap seo-agent-config");
    expect(html).toContain("not set: the code&#x27;s default");
    expect(html).toContain("worked out from the others");
    expect(html).not.toMatch(/<(input|select|textarea|button)\b/); // read-only
    expect(html).not.toContain("The Lab pods are retired");
  });

  it("says when the cache did not answer and when the lab is not set up", () => {
    const html = renderToStaticMarkup(<LabOverview lab={{ ...LAB, configured: false, cache: { ...LAB.cache, manifest: null, error: "the tool cache did not answer: URLError" } }} />);
    expect(html).toContain("the tool cache did not answer: URLError");
    expect(html).toContain("The Lab pods are retired (2026-12-18, D-444)");
  });

  it("shows why there is nothing when the agent cannot be asked", async () => {
    const html = renderToStaticMarkup(await LabSection());
    expect(html).toContain("The lab&#x27;s settings could not be read:");
    // KAN-197: the live part says why it has nothing too, and is drawn above the settings.
    expect(html).toContain("The SEO agent did not answer:");
    expect(html).toContain("Signed evidence could not be read: no database in this test");
  });
});
