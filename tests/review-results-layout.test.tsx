// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/review", redirect: () => {}, notFound: () => {} }));

import { ReviewQueue, type QueueItem } from "@/components/seo/ReviewQueue";
import * as rescan from "@/components/seo/ReviewRescan";
import { UnreviewedList, type UnreviewedItem } from "@/components/seo/ReviewRescan";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const article = (articleId: string, title: string): UnreviewedItem => ({ articleId, title, path: `/blog/${title.toLowerCase().replace(/ /g, "-")}`, lastReviewedAt: null, lastOutcome: null, openRecommendations: 2, publishedAt: "2026-10-01T00:00:00Z" });
const draft = (id: string, title: string, extra: Partial<QueueItem> = {}): QueueItem => ({
  id,
  title,
  path: `/blog/${id}`,
  collection: "blog",
  status: "ready_for_review",
  categories: [],
  changeCount: 3,
  accepted: 0,
  breakdown: "2 edits, 1 link",
  priority: 0.8,
  band: "high",
  evidence: ["Clicks fell 30% in 28 days"],
  generatedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  reviewMinutes: 4,
  failureReason: null,
  errorFlags: 0,
  inBatch: false,
  ...extra,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Calendar → Review (2026-12-15)", () => {
  it("has no rescan count picker any more", () => {
    expect("RescanControl" in rescan).toBe(false);
  });

  it("lists not-reviewed articles in aligned columns and re-reviews the ticked ones together, after a cost confirmation", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ queued: 2, requested: 2, skipped: [] }), { status: 202 }));
    vi.stubGlobal("fetch", fetch);
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    act(() => root.render(<UnreviewedList items={[article(A, "One"), article(B, "Two"), article(C, "Three")]} />));

    const headers = [...container.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headers).toEqual(["", "Article", "Last reviewed", "Last outcome", "Open recommendations", "Action"]);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
    const bulk = [...container.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Re-review") && b.textContent.includes("selected"))!;
    expect(bulk.disabled).toBe(true);

    act(() => (container.querySelector('input[aria-label="Select One"]') as HTMLInputElement).click());
    act(() => (container.querySelector('input[aria-label="Select Three"]') as HTMLInputElement).click());
    expect(bulk.textContent).toBe("Re-review 2 selected");
    await act(async () => bulk.click());

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Re-review 2 articles? Each one is a review by the AI model, which has a cost."));
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/admin/seo/review/rescan");
    expect(JSON.parse(init.body as string)).toEqual({ articleIds: [A, C] });
    expect(container.textContent).toContain("Queued 2 of 2 articles for re-review.");
  });

  it("sends nothing when the confirmation is cancelled, and select all ticks every row", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("confirm", vi.fn(() => false));
    act(() => root.render(<UnreviewedList items={[article(A, "One"), article(B, "Two")]} />));
    act(() => (container.querySelector('input[aria-label="Select all articles"]') as HTMLInputElement).click());
    const bulk = [...container.querySelectorAll("button")].find((b) => b.textContent === "Re-review 2 selected")!;
    await act(async () => bulk.click());
    expect(fetch).not.toHaveBeenCalled();
  });

  it("draws the queue as a table with one column per fact and keeps every link", () => {
    const html = renderToStaticMarkup(
      <ReviewQueue
        items={[
          draft("d1", "Kubernetes upgrades"),
          draft("d2", "New article on MCP", { kind: "new_article", status: "generating", changeCount: 0, band: "low", agent: { status: "running", node: "write_draft", outcome: null } }),
          draft("d3", "Breaking cloud news", { collection: "news", news: { job: "Cloud desk", score: 0.91, mode: "single", ageHours: 5 } }),
        ]}
      />,
    );
    const heads = [...html.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
    expect(heads).toEqual(["", "Title", "Kind", "Status", "Priority", "Changes", "Updated", "Action"]);
    expect(html.match(/<tr>/g)).toHaveLength(4); // the header row and three drafts
    for (const id of ["d1", "d2", "d3"]) expect(html).toContain(`href="/admin/review/${id}"`);
    expect(html).toContain("Optimisation");
    expect(html).toContain("New article");
    expect(html).toContain("working (write draft)");
    expect(html).toContain("Cloud desk");
    expect(html).toContain("3 changes");
    expect(html).toContain("Generating…");
    expect(html).toContain('role="region"'); // scrolls sideways inside its frame on a narrow screen
    // Drafts being written cannot be ticked; the others can.
    expect(html).toContain('aria-label="Select Kubernetes upgrades"');
    expect(html).not.toContain('aria-label="Select New article on MCP"');
  });
});
