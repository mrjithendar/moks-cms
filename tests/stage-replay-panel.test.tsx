import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const { StageReplayPanel } = await import("@/components/crewai/StageReplayPanel");

const RUN = "11111111-1111-4111-8111-111111111111";
const stage = (s: string, status: string, effect: string | null = null) => ({ stage: s, order: 0, attempt: 1, status, effect, reason: null });

/** KAN-206 (D-411): the run page's Replay and reconciliation buttons (the audited routes are tested in flow-recovery.test.ts). */
describe("stage replay panel", () => {
  it("offers Replay on each finished stage of an ended run", () => {
    const html = renderToStaticMarkup(<StageReplayPanel runId={RUN} live={false} stages={[stage("research", "committed"), stage("save", "reconciled", "draft"), stage("old", "invalidated")]} history={[]} />);
    expect(html.match(/>Replay</g)).toHaveLength(2);
    expect(html).not.toContain("It happened");
  });

  it("offers no Replay while the run is going", () => {
    const html = renderToStaticMarkup(<StageReplayPanel runId={RUN} live stages={[stage("save", "committed", "draft")]} history={[]} />);
    expect(html).not.toContain(">Replay<");
  });

  it("asks a person to settle an unconfirmed effect before anything is replayed", () => {
    const html = renderToStaticMarkup(
      <StageReplayPanel runId={RUN} live={false} stages={[stage("research", "committed"), stage("save", "uncertain", "draft")]} history={[{ at: "2026-12-17T04:00:00.000Z", actor: "admin@example.com", action: "editorial.run.replay", stage: "save" }]} />,
    );
    expect(html).toContain("It happened");
    expect(html).toContain("It didn&#x27;t happen");
    expect(html).toContain("waits for you");
    expect(html).not.toContain(">Replay<");
    expect(html).toContain("replayed save");
  });
});
