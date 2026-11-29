import { describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";

vi.mock("server-only", () => ({}));

const { newsPublishPatch } = await import("@/lib/news/publishing");

describe("what a news desk draft adds when it is published", () => {
  it("sets the type news only on a post in the news collection: other collections do not allow it", async () => {
    const db = null as unknown as Db; // no category in the document: nothing is looked up
    expect(await newsPublishPatch(db, { news: {} }, "news")).toEqual({ contentType: "news" });
    expect(await newsPublishPatch(db, { news: {} }, "blog")).toEqual({});
  });
});
