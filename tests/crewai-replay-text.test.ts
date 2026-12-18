import { describe, expect, it } from "vitest";
import { noReplaySourceText } from "@/lib/crewai/format";

// Phase 01 follow-up (D-450): a crew that no flow's run can feed (the visual crew) read "No finished run of  to replay yet".
describe("noReplaySourceText", () => {
  it("says a crew with no replayable flow has no Test run", () => {
    expect(noReplaySourceText([])).toBe("This crew has no Test run: no flow's runs can be replayed by it");
  });
  it("names the flows a crew replays", () => {
    expect(noReplaySourceText(["promotion_flow", "content_ideas_flow"])).toBe("No finished run of promotion_flow or content_ideas_flow to replay yet");
  });
});
