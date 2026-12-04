import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { DEFAULT_DOCS_ALLOWLIST, docsAllowlist } = await import("@/lib/seo-agent/config");
const { agentExtraDocsHosts, docsHosts, resetDocsHostsCache, EXTRA_HOSTS_SETTING } = await import("@/lib/seo-agent/docs-hosts");
const { fetchDocs } = await import("@/lib/seo-agent/callbacks");

/** The agent's GET /admin-settings answer with the extra-hosts field set to `value`. */
function agentAnswering(value: unknown) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(String(url));
    const field = { env: EXTRA_HOSTS_SETTING, label: "Extra documentation sites agents may read", type: "list", source: "admin", value };
    return new Response(JSON.stringify({ groups: [{ id: "agent-limits", title: "Agent limits", description: "", fields: [field], restart_pending: false }], secrets_key_set: false, refresh_seconds: 30, restart_pending: false }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, deps: { fetchImpl, env: { SEO_AGENT_TOKEN: "t".repeat(40), SEO_AGENT_URL: "http://seo-agent.test:8080" } } };
}

describe("documentation hosts (D-145)", () => {
  beforeEach(() => resetDocsHostsCache());

  it("the deployment's SEO_AGENT_DOCS_ALLOWLIST adds to the built-in list instead of replacing it", () => {
    expect(docsAllowlist({})).toEqual(DEFAULT_DOCS_ALLOWLIST);
    const list = docsAllowlist({ SEO_AGENT_DOCS_ALLOWLIST: " docs.vllm.ai , kubernetes.io" });
    expect(list).toEqual([...DEFAULT_DOCS_ALLOWLIST, "docs.vllm.ai"]);
  });

  it("adds the hosts saved in the agent's Settings, asks the agent at most every 30 seconds, and keeps the last answer when it cannot be asked", async () => {
    const agent = agentAnswering(["docs.vllm.ai", "Docs.Ray.io.", "not a host", "http://evil.example/"]);
    expect(await agentExtraDocsHosts(agent.deps, 1_000)).toEqual(["docs.vllm.ai", "docs.ray.io"]);
    expect(await agentExtraDocsHosts(agent.deps, 20_000)).toEqual(["docs.vllm.ai", "docs.ray.io"]);
    expect(agent.calls).toEqual(["http://seo-agent.test:8080/admin-settings"]);

    const down = { ...agent.deps, fetchImpl: (async () => { throw new Error("connection refused"); }) as unknown as typeof fetch };
    expect(await agentExtraDocsHosts(down, 40_000)).toEqual(["docs.vllm.ai", "docs.ray.io"]);
  });

  it("docsHosts is the built-in list, the deployment's and the admin's hosts", async () => {
    const agent = agentAnswering(["docs.vllm.ai"]);
    const hosts = await docsHosts({ ...agent.deps, env: { ...agent.deps.env, SEO_AGENT_DOCS_ALLOWLIST: "docs.ray.io" } });
    expect(hosts).toEqual([...DEFAULT_DOCS_ALLOWLIST, "docs.ray.io", "docs.vllm.ai"]);
  });

  it("without an agent to ask, only the built-in and deployment hosts apply", async () => {
    expect(await docsHosts({ env: {} })).toEqual(DEFAULT_DOCS_ALLOWLIST);
  });

  it("fetchDocs still refuses a host on no list, before any request", async () => {
    const r = await fetchDocs({ url: "https://docs.not-on-any-list.example/guide" });
    expect(r).toMatchObject({ status: 0, error: expect.stringContaining("outside the allowlist") });
  });
});
