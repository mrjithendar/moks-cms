import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// D-444 (owner, 2026-12-18): the GUI desktop on worker-4 is the only Lab; deploy/lab-tool-cache, the only workload that
// ran the lab image in namespace jithendar, is retired (jithendar.com #124 removed its manifest and its istiod egress).
// The release rollout must not roll it: its new pod's sidecar can never get ready, so the rollout timed out (KAN-188).
function rolloutJob(): string {
  const workflow = readFileSync(".github/workflows/ci-moks-cms.yml", "utf8");
  const start = workflow.indexOf("\n  rollout:\n");
  expect(start).toBeGreaterThan(0);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

describe("release rollout images", () => {
  it("rolls out the web app and the crews image, in that order", () => {
    const job = rolloutJob();
    expect(job).toContain('for image in "$REGISTRY_IMAGE" "$RUNNER_IMAGE"; do');
    expect(job).toContain("REGISTRY_IMAGE: ghcr.io/mrjithendar/moks-cms\n");
    expect(job).toContain(
      "RUNNER_IMAGE: ghcr.io/mrjithendar/moks-cms-runner\n",
    );
  });

  it("does not roll out the lab image (the retired tool cache, D-444)", () => {
    const job = rolloutJob();
    expect(job).not.toContain("LAB_IMAGE");
    expect(job).not.toContain("moks-cms-lab");
  });
});
