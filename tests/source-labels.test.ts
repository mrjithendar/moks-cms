import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
import { CALENDAR_SOURCE_LABEL, TOPIC_SOURCE_LABEL, sourceLabel, topicSourceKey } from "@/lib/editorial/source-labels";
import { queryTopics, type TopicRow } from "@/lib/editorial/topic-lifecycle";

describe("source labels (KAN-102)", () => {
  it("labels every calendar source and every topic source kind on Results", () => {
    for (const k of [...Object.keys(CALENDAR_SOURCE_LABEL), ...Object.keys(TOPIC_SOURCE_LABEL)]) expect(sourceLabel(k)).not.toBe(k);
  });

  it("labels the calendar sources Results fell back to as raw keys", () => {
    expect(sourceLabel("editorial")).toBe("Editorial");
    expect(sourceLabel("ai")).toBe("Ask the Blog or Promotion");
    expect(sourceLabel("discovery")).toBe("Topic discovery");
  });

  it("uses one label for a person on every page", () => {
    expect(CALENDAR_SOURCE_LABEL.manual).toBe(TOPIC_SOURCE_LABEL.manual);
    expect(sourceLabel("manual")).toBe("Manual");
  });

  it("uses the owner's short names in the Calendar's Source filter, with Ask the Blog and Promotion apart (D-322)", () => {
    expect(["manual", "calendar", "git", "x_search", "news", "content_idea", "dataforseo", "editorial", "ask", "promotion"].map(sourceLabel)).toEqual([
      "Manual", "Calendar", "GitHub", "X.com", "News", "Ideas", "DataForSEO", "Editorial", "Ask the Blog", "Promotion",
    ]);
  });

  it("shows unknown keys as they are", () => {
    expect(sourceLabel("unknown")).toBe("Unknown");
    expect(sourceLabel("something_new")).toBe("something_new");
  });

  it("files a Git article's linked topic under Pushed from Git, on Topics as on the Calendar (D-221)", () => {
    expect(topicSourceKey({ kind: "calendar", ref: "git" })).toBe("git");
    expect(topicSourceKey({ kind: "calendar", ref: "editorial" })).toBe("calendar");
    expect(topicSourceKey({ kind: "x_trend" })).toBe("x_trend");
    expect(TOPIC_SOURCE_LABEL.git).toBe(CALENDAR_SOURCE_LABEL.git);
    const row = (id: string, sources: { kind: string; ref?: string }[]) => ({ id, title: id, keywords: [], sources, filter: "review", firstSeenDay: "2026-12-13", firstSeenAt: "2026-12-13T10:00:00Z", lastSeenAt: "2026-12-13T10:00:00Z", category: null, calendar: null }) as unknown as TopicRow;
    const all = [row("git", [{ kind: "calendar", ref: "git" }]), row("idea", [{ kind: "calendar", ref: "editorial" }]), row("x", [{ kind: "x_trend" }])];
    const ids = (source: string) => queryTopics(all, { source }).rows.map((t) => t.id).sort();
    expect(ids("git")).toEqual(["git"]);
    expect(ids("calendar")).toEqual(["idea"]);
    expect(ids("x_trend")).toEqual(["x"]);
  });
});
