import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { LabStatus } from "@/lib/seo-agent/client";
import type { EvidenceSummary } from "@/lib/lab/evidence-ingest";

vi.mock("server-only", () => ({}));

/**
 * Settings → AI & SEO → Lab, live part (KAN-197, D-409): the Lab worker and target, the queue, signed evidence and the
 * alerts, read-only, in expandable sections (no tabs), with every credential kept off the page.
 */
const { LabLiveView } = await import("@/app/admin/settings/sections/lab-status");
const { LAB_ALERTS, desktopLink, loadLabLive, redactCredentials } = await import("@/lib/lab/status");
const { labStatus } = await import("@/lib/seo-agent/client");

const STATUS: LabStatus = {
  checked_at: "2026-12-16T12:00:00+00:00",
  configured: true,
  target: {
    name: "linux-lab",
    state: "ready",
    error: null,
    nodes: [{ name: "worker-4", ready: true, ready_since: "2026-12-16T08:00:00Z", schedulable: true, lab_node: true, blocking_taints: [], gui: true, pressure: [], kubelet: "v1.31.4+k3s1", allocatable: { cpu: "8", memory: "31Gi" } }],
  },
  queue: {
    in_flight: 2,
    waiting: 1,
    error: null,
    demand: { tool_cache: 1, "lab-pool-localstack": 0 },
    jobs: [
      { name: "seo-lab-aaaa", created_at: "2026-12-16T11:58:00Z", state: "running", waiting_reason: null },
      { name: "seo-lab-bbbb", created_at: "2026-12-16T11:59:00Z", state: "waiting", waiting_reason: "no node can take it (the Lab worker is full, cordoned or not Ready); it waits and does not move to another worker" },
    ],
  },
};
const EVIDENCE: EvidenceSummary = {
  week: { accepted: 5, rejected: 2 },
  reasons: [{ reason: "replayed", n: 1 }, { reason: "stale", n: 1 }],
  recent: [
    { id: "e1", status: "accepted", reason: null, kind: "emulation", target: "linux-lab", mode: "sandbox", articleId: "p1", signedAt: "2026-12-16T11:00:00+00:00", expiresAt: "2027-01-15T11:00:00+00:00", createdAt: "2026-12-16T11:00:01Z" },
    { id: "e2", status: "rejected", reason: "replayed", kind: "container", target: "linux-lab", mode: "sandbox", articleId: "p1", signedAt: null, expiresAt: null, createdAt: "2026-12-16T11:05:00Z" },
  ],
};
const live = (over: Partial<Parameters<typeof LabLiveView>[0]["live"]> = {}) => ({ status: STATUS, statusError: null, evidence: EVIDENCE, evidenceError: null, desktop: null, ...over });

describe("Lab page: live status", () => {
  it("shows the worker, the queue with waiting reasons, evidence and the alerts", () => {
    const html = renderToStaticMarkup(<LabLiveView live={live()} />);
    for (const text of ["Worker and target: linux-lab", "worker-4", "worker-4, GUI label set", "8 CPU / 31Gi", "desktop runs", "2 in flight, 1 waiting", "seo-lab-bbbb", "does not move to another worker", "tool_cache 1", "5 countersigned, 2 refused this week", "replayed (1); stale (1)", "emulated services (not the real cloud)", "countersigned", "refused"])
      expect(html, text).toContain(text);
    for (const a of LAB_ALERTS) expect(html).toContain(a.name);
    expect(html).not.toContain("lab-pool-localstack 0");
  });

  it("is read-only, has no tabs, and opens each part as an expandable section", () => {
    const html = renderToStaticMarkup(<LabLiveView live={live()} />);
    expect(html).not.toMatch(/<(input|select|textarea|button|form)\b/);
    expect(html).not.toMatch(/role="tab(list)?"/);
    expect(html.match(/<details/g)).toHaveLength(4);
    expect(html.match(/<details open=""/g)).toHaveLength(1); // the worker is open; the rest expand on demand
  });

  it("lays out for phones and desktops: tables become cards, headers wrap, long names break", () => {
    const html = renderToStaticMarkup(<LabLiveView live={live()} />);
    const tables = html.match(/<table[^>]*>/g) ?? [];
    expect(tables).toHaveLength(3);
    for (const t of tables) expect(t).toContain('data-stack=""'); // drawn as cards under 640 px (globals.css)
    expect(html).toContain("flex-wrap");
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).not.toMatch(/\bw-\[\d{3,}px\]|min-w-\[\d{3,}px\]/); // no fixed width wider than a phone
  });

  it("says what is wrong when the worker is missing or not ready, and never guesses", () => {
    const notJoined = renderToStaticMarkup(<LabLiveView live={live({ status: { ...STATUS, target: { ...STATUS.target, state: "not_joined", nodes: [] } } })} />);
    expect(notJoined).toContain("No node carries the Lab label yet");
    expect(notJoined).toContain("Not joined");
    const down = renderToStaticMarkup(<LabLiveView live={live({ status: { ...STATUS, target: { ...STATUS.target, state: "unavailable", nodes: [{ ...STATUS.target.nodes[0]!, ready: false, blocking_taints: ["moks.io/dedicated=lab:NoSchedule"] }] } } })} />);
    expect(down).toContain("not ready. Lab Jobs wait");
    expect(down).toContain("blocked by taint: moks.io/dedicated=lab:NoSchedule");
    const unknown = renderToStaticMarkup(<LabLiveView live={live({ status: { ...STATUS, target: { ...STATUS.target, state: "unknown", nodes: [], error: "HTTP 403" } } })} />);
    expect(unknown).toContain("could not be read (HTTP 403). Nothing is assumed.");
    const off = renderToStaticMarkup(<LabLiveView live={live({ status: { ...STATUS, configured: false, target: { ...STATUS.target, state: "unknown", nodes: [], error: "no Kubernetes access" } } })} />);
    expect(off).toContain("retired on 2026-12-18 (D-444)");
    expect(off).not.toContain("could not be read");
    expect(off).toContain("Off");
    const none = renderToStaticMarkup(<LabLiveView live={live({ status: null, statusError: "The SEO agent did not answer: down", evidence: null, evidenceError: "Signed evidence could not be read: no table" })} />);
    expect(none).toContain("The SEO agent did not answer: down");
    expect(none).toContain("Signed evidence could not be read: no table");
    expect(none).toContain("Unknown");
  });

  it("drops anything that looks like a credential from the agent's answer before the page sees it", async () => {
    const leaky = {
      ...STATUS,
      target: { ...STATUS.target, nodes: [{ ...STATUS.target.nodes[0]!, rdp_password: "hunter2", ssh_private_key: "-----BEGIN OPENSSH PRIVATE KEY-----", extra: { api_token: "tok", Authorization: "Bearer x", vnc: "p" } }] },
    } as unknown as LabStatus;
    const got = await loadLabLive({ status: async () => leaky, evidence: async () => EVIDENCE, env: {} });
    const text = JSON.stringify(got);
    for (const secret of ["hunter2", "OPENSSH", "tok", "Bearer x", "rdp_password", "ssh_private_key", '"vnc"']) expect(text, secret).not.toContain(secret);
    const html = renderToStaticMarkup(<LabLiveView live={got} />);
    expect(html).not.toContain("hunter2");
    expect(redactCredentials({ a: [{ password: "x", ok: 1 }], passphrase: "y", Secret: "z" })).toEqual({ a: [{ ok: 1 }] });
  });

  it("links desktop access only through a plain https gateway address, never with credentials in it", () => {
    expect(desktopLink({})).toBeNull();
    expect(desktopLink({ LAB_DESKTOP_URL: "http://desktop.example.com" })).toBeNull();
    expect(desktopLink({ LAB_DESKTOP_URL: "https://user:pw@desktop.example.com/" })).toBeNull();
    expect(desktopLink({ LAB_DESKTOP_URL: "https://desktop.example.com/?token=abc" })).toBeNull();
    expect(desktopLink({ LAB_DESKTOP_URL: "https://desktop.example.com/#pw" })).toBeNull();
    expect(desktopLink({ LAB_DESKTOP_URL: "rdp://desktop.example.com" })).toBeNull();
    expect(desktopLink({ LAB_DESKTOP_URL: "https://desktop.example.com/lab" })).toBe("https://desktop.example.com/lab");
    const html = renderToStaticMarkup(<LabLiveView live={live({ desktop: "https://desktop.example.com/lab" })} />);
    expect(html).toContain('href="https://desktop.example.com/lab"');
    expect(html).toContain("No password or key is stored on this site");
  });

  it("asks the agent with its token for the status", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("http://agent:8080/internal/lab/status");
      expect((init!.headers as Record<string, string>).Authorization).toBe(`Bearer ${"t".repeat(40)}`);
      return new Response(JSON.stringify(STATUS), { status: 200 });
    });
    const got = await labStatus({ fetchImpl: fetchImpl as unknown as typeof fetch, env: { SEO_AGENT_URL: "http://agent:8080", SEO_AGENT_TOKEN: "t".repeat(40) } });
    expect(got.target.state).toBe("ready");
  });
});
