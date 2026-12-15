import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Admin redesign clean-up (Phases 8 and 9): Topics and Pipeline are part of Editorial → Calendar's list (D-313, #535)
 * and their old pages are only redirects now; Results is a Calendar sub-page again (D-315), where an old link's filters
 * become the page's own keys. Old addresses keep opening the same thing: every filter an old link carried becomes a
 * filter the page reads (not one it silently drops back to its default).
 */
vi.mock("server-only", () => ({}));
const redirects: string[] = [];
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
}));

const { pipelineAddress, resultsAddress, topicsAddress } = await import("@/lib/editorial/legacy-calendar-addresses");
const { PIPELINE_GROUP_STATUS, RESULTS_KEYS } = await import("@/lib/editorial/calendar-address-keys");
const { parseWorkspaceQuery } = await import("@/lib/editorial/workspace");
const { parseResultsQuery } = await import("@/lib/editorial/feedback");
const { TOPIC_FILTERS } = await import("@/lib/editorial/topic-lifecycle");

type Raw = Record<string, string>;
const queryOf = (address: string) => {
  const u = new URL(address, "https://example.com");
  return { path: u.pathname, hash: u.hash, params: Object.fromEntries(u.searchParams) as Raw };
};

describe("old Calendar view addresses (lib/editorial/legacy-calendar-addresses.ts)", () => {
  it("every Topics status filter opens the Calendar list with a status (and validation) the list understands", () => {
    for (const id of ["all", ...TOPIC_FILTERS.map((f) => f.id)]) {
      const { path, params } = queryOf(topicsAddress({ status: id }));
      expect(path).toBe("/admin/calendar");
      const parsed = parseWorkspaceQuery(params);
      expect(parsed.status, `status=${id}`).toBe(params.status);
      if (params.validation) expect(parsed.validation, `validation for ${id}`).toBe(params.validation);
    }
  });

  it("Topics' search, source, category and sort carry over; an unknown filter opens all items", () => {
    const { params } = queryOf(topicsAddress({ status: "valid", q: "kubernetes cost", source: "news", category: "cloud", sort: "score", page: "3" }));
    const parsed = parseWorkspaceQuery(params);
    expect(parsed).toMatchObject({ status: "validated", q: "kubernetes cost", source: "news", category: "cloud", sort: "score" });
    expect(params.page).toBeUndefined();
    expect(parseWorkspaceQuery(queryOf(topicsAddress({ status: "nonsense" })).params).status).toBe("all");
  });

  it("Results' old filters, metric and sort become the Performance summary's own keys, with its panel open (D-315, D-342)", () => {
    const old = { period: "90", source: "news", category: "cloud", collection: "blog", metric: "impressions", sort: "d28", dir: "asc" };
    const { path, hash, params } = queryOf(resultsAddress(old));
    expect(path).toBe("/admin/calendar");
    expect(hash).toBe("#results");
    expect(params.panels).toBe("planner,results");
    const read = parseResultsQuery(Object.fromEntries(Object.entries(RESULTS_KEYS).map(([k, key]) => [k, params[key] ?? ""])));
    expect(read).toEqual(parseResultsQuery(old));
    // The list's own filters are untouched by the section's keys.
    expect(params.source).toBeUndefined();
    expect(resultsAddress({})).toBe("/admin/calendar?panels=planner%2Cresults#results");
  });

  it("Pipeline opens the Calendar, and each of its old group anchors maps to a status the list understands", () => {
    expect(pipelineAddress()).toBe("/admin/calendar");
    for (const [group, status] of Object.entries(PIPELINE_GROUP_STATUS)) expect(parseWorkspaceQuery({ status }).status, group).toBe(status);
  });
});

describe("the old pages redirect there (app/admin/(growth)/calendar/*)", () => {
  beforeEach(() => void (redirects.length = 0));
  type Page = (p: { searchParams: Promise<Raw> }) => unknown;
  const pages = {
    topics: () => import("@/app/admin/(growth)/calendar/topics/page"),
    pipeline: () => import("@/app/admin/(growth)/calendar/pipeline/page"),
    results: () => import("@/app/admin/(growth)/calendar/results/page"),
  };
  const visit = async (file: keyof typeof pages, searchParams: Raw = {}): Promise<string | undefined> => {
    const page = (await pages[file]()).default as Page;
    await expect(Promise.resolve().then(() => page({ searchParams: Promise.resolve(searchParams) }))).rejects.toThrow("NEXT_REDIRECT");
    return redirects.at(-1);
  };

  it("Topics, Pipeline, and Results with an old filter", async () => {
    expect(await visit("topics", { status: "review", q: "eks" })).toBe(topicsAddress({ status: "review", q: "eks" }));
    expect(await visit("pipeline")).toBe("/admin/calendar");
    expect(await visit("results", { metric: "position" })).toBe("/admin/calendar?rmetric=position&panels=planner%2Cresults#results");
  });
});
