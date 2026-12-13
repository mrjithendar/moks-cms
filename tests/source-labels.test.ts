import { describe, expect, it } from "vitest";
import { CALENDAR_SOURCE_LABEL, TOPIC_SOURCE_LABEL, sourceLabel } from "@/lib/editorial/source-labels";

describe("source labels (KAN-102)", () => {
  it("labels every calendar source and every topic source kind on Results", () => {
    for (const k of [...Object.keys(CALENDAR_SOURCE_LABEL), ...Object.keys(TOPIC_SOURCE_LABEL)]) expect(sourceLabel(k)).not.toBe(k);
  });

  it("labels the calendar sources Results fell back to as raw keys", () => {
    expect(sourceLabel("editorial")).toBe("Editorial idea");
    expect(sourceLabel("ai")).toBe("AI (reader questions, Promotion)");
    expect(sourceLabel("discovery")).toBe("Topic discovery");
  });

  it("uses one label for a person on every page", () => {
    expect(CALENDAR_SOURCE_LABEL.manual).toBe(TOPIC_SOURCE_LABEL.manual);
    expect(sourceLabel("manual")).toBe("Added by hand");
  });

  it("shows unknown keys as they are", () => {
    expect(sourceLabel("unknown")).toBe("Unknown");
    expect(sourceLabel("something_new")).toBe("something_new");
  });
});
