import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { deliverTestNotifications, payloadsFor } from "@/lib/slo/delivery";
import { simulateAlerts, type WindowData } from "@/lib/slo/evaluate";
import { loadSloSpec } from "@/lib/slo/spec";

vi.mock("server-only", () => ({}));

// KAN-207 (D-412): the SLO alerts' notifications, rendered as the site's webhook renders them. Delivery reaches only an
// approved test channel; by default it is a dry run that sends nothing.
const spec = loadSloSpec();
const DIR = "tests/fixtures/agent-evals/windows";
const win = (name: string) => JSON.parse(fs.readFileSync(`${DIR}/${name}.json`, "utf8")) as WindowData;
const timeline = JSON.parse(fs.readFileSync(`${DIR}/timeline.json`, "utf8")) as { steps: [string, string][] };
const payloads = payloadsFor(spec, simulateAlerts(spec, timeline.steps.map(([at, name]) => ({ at, data: win(name) }))));

describe("SLO alert delivery tests", () => {
  it("is a dry run without a test channel: everything is rendered, nothing is sent", async () => {
    const send = vi.fn();
    const r = await deliverTestNotifications(payloads, { env: {}, send });
    expect(send).not.toHaveBeenCalled();
    expect(r.mode).toBe("dry_run");
    expect(r.delivered.map((d) => d.subject)).toEqual([
      "[FIRING:1] AgentSloStageLatencyP95High (warning)",
      "[RESOLVED] AgentSloStageLatencyP95High (warning)",
      "[FIRING:1] AgentSloFlowSuccessFastBurn (warning)",
      "[RESOLVED] AgentSloFlowSuccessFastBurn (warning)",
    ]);
  });

  it("is a dry run with a test channel but no sender passed in (no default sender exists)", async () => {
    const r = await deliverTestNotifications(payloads, { env: { ALERT_TEST_CHANNEL: "slo-tests" } });
    expect(r).toMatchObject({ mode: "dry_run", channel: null });
  });

  it("sends only to the configured test channel", async () => {
    const send = vi.fn(async () => undefined);
    const r = await deliverTestNotifications(payloads, { env: { ALERT_TEST_CHANNEL: " slo-tests " }, send });
    expect(r).toMatchObject({ mode: "test_channel", channel: "slo-tests" });
    expect(send).toHaveBeenCalledTimes(4);
    expect(new Set(send.mock.calls.map((c) => (c as unknown as string[])[0]))).toEqual(new Set(["slo-tests"]));
  });

  it("delivers the same notification once (Alertmanager retry, HA pair) and the recovery notice separately", async () => {
    const send = vi.fn(async () => undefined);
    const seen = new Set<string>();
    const first = await deliverTestNotifications([...payloads, ...payloads], { env: { ALERT_TEST_CHANNEL: "slo-tests" }, send, seen });
    expect(first.delivered).toHaveLength(4);
    expect(first.duplicates).toBe(4);
    const again = await deliverTestNotifications(payloads, { env: { ALERT_TEST_CHANNEL: "slo-tests" }, send, seen });
    expect(again.delivered).toHaveLength(0);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("renders the runbook on every notice and the recovery note on resolved ones", async () => {
    const { delivered } = await deliverTestNotifications(payloads, { env: {} });
    for (const d of delivered) expect(d.text).toMatch(/Runbook: https:\/\/github\.com\/moks-tech\/moks-cms\/blob\/master\/docs\/slo\/RUNBOOK\.md#[a-z-]+/);
    expect(delivered[1]!.text).toContain("Recovery: Back within the proposed SLO");
    expect(delivered[1]!.text).toContain("Ended: 2026-12-17T01:15:00Z");
    expect(delivered[1]!.text).toContain("Started: 2026-12-17T00:45:00Z");
    expect(delivered[0]!.text).not.toContain("Recovery:");
  });
});
