import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { schema, setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";
import * as sh from "@/lib/editorial/quality/shingles";
import * as orig from "@/lib/editorial/quality/originality";
import * as checks from "@/lib/editorial/quality/checks";
import { evidenceOf, gatherFacts } from "@/lib/editorial/quality/facts";
import * as qsettings from "@/lib/editorial/quality/settings";
import * as store from "@/lib/editorial/quality/store";
import { criticalBlockers } from "@/lib/editorial/quality/checks";
import { articleFacts, runArticleRules } from "@/lib/seo-intel/article-rules";

type Facts = checks.QualityFacts;
type Result = import("@/lib/editorial/quality/types").CheckResult;

// --- shared fixture (KAN-171, D-389): the TypeScript and Python shingles must agree ------------------------------------

type Fixture = {
  shingleSize: number;
  prose: { name: string; text: string; paragraphs: string[][] }[];
  measures: { name: string; a: string; b: string; shinglesA: number; shinglesB: number; jaccard: number; containment: number }[];
  copies: { name: string; article: string; sources: string[]; copied: { paragraph: number; source: number; share: number; words: number }[]; overlap: number[] }[];
};
const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../seo-agent/tests/fixtures/shingles.json"), "utf8")) as Fixture;
const set = (t: string) => sh.shingleSet(sh.proseParagraphs(t));

describe("shingles (shared fixture with seo-agent)", () => {
  it("uses 5-word shingles", () => expect(sh.SHINGLE_SIZE).toBe(fixture.shingleSize));

  for (const c of fixture.prose) {
    it(`prose: ${c.name}`, () => expect(sh.proseParagraphs(c.text)).toEqual(c.paragraphs));
  }
  for (const c of fixture.measures) {
    it(`measures: ${c.name}`, () => {
      const a = set(c.a);
      const b = set(c.b);
      expect([a.size, b.size]).toEqual([c.shinglesA, c.shinglesB]);
      expect(sh.jaccard(a, b)).toBeCloseTo(c.jaccard, 9);
      expect(sh.containment(a, b)).toBeCloseTo(c.containment, 9);
    });
  }
  for (const c of fixture.copies) {
    it(`copies: ${c.name}`, () => {
      const paras = sh.proseParagraphs(c.article);
      const srcs = c.sources.map(set);
      const copied = sh.copiedParagraphs(paras, srcs, { minWords: orig.COPY_MIN_WORDS, share: orig.DEFAULT_ORIGINALITY.paragraphCopy });
      expect(copied.map((x) => ({ paragraph: x.paragraph, source: x.source, share: x.share, words: x.words }))).toEqual(c.copied);
      expect(sh.sourceOverlap(sh.shingleSet(paras), srcs).map((x) => x.share)).toEqual(c.overlap);
    });
  }

  it("keeps a shingle set bounded on very long text", () => {
    const words = Array.from({ length: 60_000 }, (_, i) => `w${i}`);
    expect(sh.shingleSet([words]).size).toBe(sh.MAX_SHINGLES);
    expect(sh.jaccard(new Set(), new Set())).toBe(0);
    expect(sh.containment(new Set(), new Set(["a"]))).toBe(0);
  });
});

describe("boilerplate lists match the writer's (writing.py)", () => {
  const py = fs.readFileSync(path.resolve(__dirname, "../seo-agent/app/flows/writing.py"), "utf8");

  it("has the same filler phrases in the same order", () => {
    const block = /^PHRASES: tuple\[str, \.\.\.\] = \(([\s\S]*?)^\)/m.exec(py)![1]!;
    const phrases = [...block.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
    expect(phrases).toEqual([...orig.BOILERPLATE_PHRASES]);
  });

  it("has the same generic introductions", () => {
    const block = /^GENERIC_INTRO = re\.compile\(([\s\S]*?)re\.I,/m.exec(py)![1]!;
    const pattern = [...block.matchAll(/r"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("");
    expect(pattern).toBe(orig.GENERIC_INTRO.source);
  });
});

// --- the score -------------------------------------------------------------------------------------------------------

const LAB_ARTICLE = [
  "We moved a three-node test cluster from the Cluster Autoscaler to Karpenter last week and timed every step against our own deployment.",
  "## What we ran",
  "Our pending pods waited forty seconds for a node under the old setup. With Karpenter the same deployment of twelve replicas got a node in eleven seconds, and the spare node was removed four minutes after we scaled down.",
  "```bash\nkubectl scale deployment/web --replicas=12\nkubectl get nodes -w\n```",
  "## What surprised us",
  "Consolidation replaced two small nodes with one larger node overnight, which cut our test bill but restarted a job we had forgotten to protect with a disruption budget.",
  "## What to check before you switch",
  "Write down which workloads cannot be restarted, give them a budget, and compare a week of node hours before and after the move.",
].join("\n\n");

const SOURCE_TEXT =
  "Karpenter is an open-source node lifecycle management project built for Kubernetes. Adding Karpenter to a Kubernetes cluster can dramatically improve the efficiency and cost of running workloads on that cluster. Karpenter observes the aggregate resource requests of unschedulable pods and makes decisions to launch and terminate nodes to minimize scheduling latencies and infrastructure cost.";
const COPIED_PARAGRAPH =
  "Karpenter is an open-source node lifecycle management project built for Kubernetes. It observes the aggregate resource requests of unschedulable pods and makes decisions to launch and terminate nodes to minimize scheduling latencies and infrastructure cost.";

describe("originality score", () => {
  const settings = orig.DEFAULT_ORIGINALITY;
  const sources = [{ ref: "research:1", url: "https://karpenter.sh/docs/", text: SOURCE_TEXT }];

  it("an original Lab-backed article scores high and is not blocked", () => {
    const o = orig.originalityOf({ body: LAB_ARTICLE, sources, corpus: null, contributions: { lab: 2, author: 1, diagrams: 1 }, settings });
    expect(o.source.blocked).toBe(false);
    expect(o.source.copies).toEqual([]);
    expect(o.boilerplate.intro).toBeNull();
    expect(o.score).toBeGreaterThanOrEqual(90);
  });

  it("a paragraph copied from a source is found and blocks", () => {
    const body = `${LAB_ARTICLE}\n\n## Background\n\n${COPIED_PARAGRAPH}`;
    const o = orig.originalityOf({ body, sources, corpus: null, contributions: { lab: 2, author: 0, diagrams: 0 }, settings });
    expect(o.source.blocked).toBe(true);
    expect(o.source.copies).toHaveLength(1);
    expect(o.source.copies[0]).toMatchObject({ url: "https://karpenter.sh/docs/", source: "research:1" });
    expect(o.source.copies[0]!.share).toBeGreaterThan(0.8);
  });

  it("the same paragraph quoted, or in a code block, is allowed", () => {
    const quoted = `${LAB_ARTICLE}\n\n## Background\n\nThe project describes itself this way:\n\n> ${COPIED_PARAGRAPH}`;
    const code = `${LAB_ARTICLE}\n\n\`\`\`text\n${COPIED_PARAGRAPH}\n\`\`\``;
    for (const body of [quoted, code]) {
      const o = orig.originalityOf({ body, sources, corpus: null, contributions: { lab: 0, author: 0, diagrams: 0 }, settings });
      expect(o.source.copies).toEqual([]);
      expect(o.source.blocked).toBe(false);
    }
  });

  it("a generic intro and filler phrases lower the score", () => {
    const generic = [
      "In today's fast-paced world, Kubernetes plays a crucial role for every team. Let's dive in.",
      "It is worth noting that autoscaling is a game-changer. Needless to say, it is seamless and cutting-edge.",
      "At the end of the day, the power of autoscaling will take your cluster to the next level. In conclusion, autoscaling is revolutionary.",
    ].join("\n\n");
    const b = orig.boilerplateOf(generic, sh.wordsOf(generic).length);
    expect(b.intro).toMatch(/^In today's fast-paced world/);
    expect(b.per100).toBeGreaterThan(5);
    const o = orig.originalityOf({ body: generic, sources: [], corpus: null, contributions: { lab: 0, author: 0, diagrams: 0 }, settings });
    expect(o.score).toBeLessThan(settings.minScore!);
  });

  it("repeated paragraphs count once each repeat", () => {
    const p = sh.wordsOf("Set a pod disruption budget on every workload that cannot restart safely during consolidation.");
    expect(orig.repeatedParagraphRatio([p, p, sh.wordsOf("Something entirely different that we wrote about node pools and taints.")])).toBeCloseTo(1 / 3, 5);
    expect(orig.repeatedParagraphRatio([])).toBe(0);
  });

  it("finds the published post the article overlaps most", () => {
    const corpus = [
      { path: "/blog/other", title: "Other", body: "Nothing in common with the draft at all, this is about DNS records and TTLs." },
      { path: "/blog/karpenter", title: "Karpenter", body: LAB_ARTICLE },
    ];
    expect(orig.closestPost(LAB_ARTICLE, corpus)).toMatchObject({ path: "/blog/karpenter", containment: 1 });
    const o = orig.originalityOf({ body: LAB_ARTICLE, sources: [], corpus: orig.closestPost(LAB_ARTICLE, corpus), contributions: { lab: 0, author: 0, diagrams: 0 }, settings });
    expect(o.parts.corpus).toBe(0);
  });

  it("an empty article scores 0", () => {
    expect(orig.originalityOf({ body: "", sources, corpus: null, contributions: { lab: 0, author: 0, diagrams: 0 }, settings }).score).toBe(0);
  });
});

// --- the checks ------------------------------------------------------------------------------------------------------

/** Minimal facts for the originality checks. */
function facts(body: string, over: Partial<Facts> = {}): Facts {
  return {
    now: new Date("2027-06-15T04:30:00Z"),
    post: { id: "p1", collection: "blog", slug: "s", path: "/blog/s", url: "https://example.com/blog/s", title: "T", description: "D", body, category: "k", tags: [], contentType: "article", seoTitle: null, seoDescription: null, focusKeyphrase: null, canonicalUrl: null, featuredImage: null, socialImage: null, socialTitle: null, socialDescription: null, customJsonLd: null, noindex: false, sources: [], status: "draft", version: 1, publishedAt: null, updatedAt: null },
    calendar: null,
    draft: { id: "d1", calendarId: "c1", flags: [], sources: [] },
    research: null,
    topic: null,
    topicGateOn: false,
    images: [],
    requested: [],
    duplicates: [],
    similar: null,
    internalLinks: [],
    cannibalization: [],
    siblings: { sameTopic: [], samePost: [], sameTitle: [] },
    publishIssues: [],
    outline: false,
    customJsonLdError: null,
    aiLabelsOn: true,
    earlierApproval: null,
    settings: { ...qsettings.DEFAULT_QUALITY_SETTINGS, enabled: true },
    claimContext: { aiDrafted: true, evidence: evidenceOf({ research: { sources: [{ id: "s1", url: "https://karpenter.sh/docs/" }], evidence: [{ id: "e1", sourceId: "s1", status: "supported", excerpt: SOURCE_TEXT }] }, document: null, brief: null }).evidence, unverified: [], reviews: {} },
    ...over,
  } as unknown as Facts;
}
const byId = (results: Result[], id: string) => results.find((r) => r.checkId === id);
const asStored = (results: Result[]) => results.map((r) => ({ ...r, ...checks.CHECK_BY_ID.get(r.checkId)! }));

describe("originality checks", () => {
  it("are new in quality-v3: older runs are not judged on them", () => {
    expect(checks.QUALITY_VERSION).toBe("quality-v3");
    expect(checks.CHECK_BY_ID.get("source_copying")).toMatchObject({ category: "content", mandatory: true, since: "quality-v3" });
    expect(checks.CHECK_BY_ID.get("originality_score")).toMatchObject({ category: "content", mandatory: false, since: "quality-v3" });
    expect(checks.CRITICAL_CHECKS.has("source_copying")).toBe(true);
  });

  it("a copied paragraph fails source_copying and blocks approval even with the gate off", () => {
    const res = checks.originalityChecks(facts(`${LAB_ARTICLE}\n\n## Background\n\n${COPIED_PARAGRAPH}`));
    const copy = byId(res, "source_copying")!;
    expect(copy.status).toBe("failed");
    expect(copy.explanation).toContain("https://karpenter.sh/docs/");
    expect(copy.explanation).toMatch(/own words, or quote it with the source named/);
    expect(criticalBlockers(asStored(res) as never).map((c) => c.checkId)).toContain("source_copying");
  });

  it("the original Lab-backed article passes both and stores its score in the run", () => {
    const res = checks.originalityChecks(facts(LAB_ARTICLE, { lab: { transcript: [{ block: 1, command: "kubectl scale", stdout: "ok", outcome: "passed", timedOut: false }, { block: 2, command: "kubectl get nodes", stdout: "ok", outcome: "passed", timedOut: false }] } } as never));
    expect(byId(res, "source_copying")!.status).toBe("passed");
    const score = byId(res, "originality_score")!;
    expect(score.status).toBe("passed");
    expect(score.evidence).toMatchObject({ score: expect.any(Number), parts: expect.any(Object), contributions: { lab: 2 } });
    expect((score.evidence as { score: number }).score).toBeGreaterThanOrEqual(85);
    expect(score.explanation).toMatch(/^Originality \d+\/100/);
  });

  it("a generic intro is a warning, not a blocker", () => {
    const res = checks.originalityChecks(facts(`In today's fast-paced world, every team needs autoscaling.\n\n${LAB_ARTICLE}`));
    const score = byId(res, "originality_score")!;
    expect(score.status).toBe("warning");
    expect(score.explanation).toMatch(/generic/i);
    expect(criticalBlockers(asStored(res) as never).map((c) => c.checkId)).not.toContain("originality_score");
  });

  it("with no research text on record, copying is skipped (never guessed)", () => {
    const res = checks.originalityChecks(facts(LAB_ARTICLE, { claimContext: { aiDrafted: true, evidence: [], unverified: [], reviews: {} } } as never));
    expect(byId(res, "source_copying")!.status).toBe("skipped");
  });

  it("thresholds come from settings: a higher article overlap limit lets a short borrowed passage through", () => {
    const loose = { ...qsettings.DEFAULT_QUALITY_SETTINGS, enabled: true, originality: { minScore: null, sourceOverlap: 1, paragraphCopy: 1 } };
    const res = checks.originalityChecks(facts(`${LAB_ARTICLE}\n\n## Background\n\n${COPIED_PARAGRAPH}`, { settings: loose } as never));
    expect(byId(res, "source_copying")!.status).toBe("passed");
    expect(byId(res, "originality_score")!.status).toBe("passed"); // no minimum set
  });

  it("are part of the rule checks", () => {
    const ids = checks.ruleChecks(facts(LAB_ARTICLE)).map((r) => r.checkId);
    expect(ids).toEqual(expect.arrayContaining(["source_copying", "originality_score"]));
  });
});

describe("originality settings", () => {
  it("default to a 60 minimum, 15% of the article or 60% of a paragraph from one source", () => {
    expect(qsettings.DEFAULT_QUALITY_SETTINGS.originality).toEqual({ minScore: 60, sourceOverlap: 0.15, paragraphCopy: 0.6 });
  });
});

describe("originality baseline over published posts (read only)", () => {
  it("scores each post against the others and reports the spread, overlaps and the lowest", async () => {
    const { originalityBaseline, renderBaselineMarkdown } = await import("@/lib/editorial/quality/originality-baseline");
    const generic = "In today's fast-paced world, autoscaling plays a crucial role. Let's dive in. It is worth noting that it is a game-changer and seamless.";
    const r = originalityBaseline(
      [
        { id: "1", path: "/blog/lab", title: "Lab", body: LAB_ARTICLE },
        { id: "2", path: "/blog/lab-copy", title: "Lab again", body: `${LAB_ARTICLE}\n\nOne more line of our own about it.` },
        { id: "3", path: "/blog/generic", title: "Generic", body: generic },
        { id: "4", path: "/blog/empty", title: "Empty", body: "```bash\nls\n```" },
      ],
      { ...orig.DEFAULT_ORIGINALITY, minScore: 60 },
    );
    expect(r).toMatchObject({ posts: 4, scored: 3, genericIntros: 1 });
    expect(r.overlappingPairs.map((p) => [p.path, p.other])).toEqual(expect.arrayContaining([["/blog/lab", "/blog/lab-copy"]]));
    expect(r.lowest[0]!.path).toBe("/blog/generic");
    expect(r.belowMinimum).toBe(r.rows.filter((x) => x.score < 60).length);
    expect(r.distribution!.min).toBeLessThanOrEqual(r.distribution!.median);
    expect(renderBaselineMarkdown(r)).toContain("Below the minimum of 60");
  });

  it("the script reads only, with bounded paging", async () => {
    const { parseArgs } = await import("../scripts/originality-baseline");
    expect(parseArgs(["--database-url", "postgres://x", "--page-size", "50"])).toMatchObject({ pageSize: 50, maxPosts: 5000, minScore: 60, out: "originality-baseline" });
    expect(() => parseArgs(["--page-size", "0"])).toThrow(/whole number/);
    const text = fs.readFileSync(path.resolve(__dirname, "../scripts/originality-baseline.ts"), "utf8");
    expect(text).toContain('sql.begin("isolation level repeatable read read only"');
    expect(text).not.toMatch(/\b(insert|update|delete)\s+(into|from)?\s*\w/i);
  });
});

// --- the editor's "Generic wording" finding (writing-quality-10) ----------------------------------------------------

describe("generic_content editor rule", () => {
  const facts = (body: string) =>
    articleFacts({
      id: "p", collection: "blog", slug: "p", title: "Rotating database passwords", description: "How we rotate them.", body, category: "k", tags: [], contentType: "tutorial",
      seoTitle: null, seoDescription: null, featuredImage: { src: "/media/cover.webp", alt: "Cover" }, publishedAt: null, updatedAt: null, noindex: false, canonicalUrl: null,
    });
  const ids = (body: string, scope: "audit" | "editor") => runArticleRules(facts(body), {}, scope).map((f) => f.check);
  const filler = "In today's fast-paced digital world, security is more important than ever. Let's dive in. This is a game-changer for teams of all sizes, and it plays a crucial role in keeping data safe.";

  it("flags filler phrases in the editor and says which ones", () => {
    const f = runArticleRules(facts(filler), {}, "editor").find((x) => x.check === "generic_content");
    expect(f?.severity).toBe("warning");
    expect(f?.message).toMatch(/Generic wording/);
    expect(Object.keys((f?.detail as { phrases: Record<string, number> }).phrases).length).toBeGreaterThanOrEqual(2);
  });
  it("flags a stock introduction on its own", () => {
    expect(ids("In today's fast-paced world, teams rotate passwords by hand.", "editor")).toContain("generic_content");
  });
  it("leaves specific, first-hand writing alone", () => {
    expect(ids("We rotate the orders database password every 30 days. Two workers cached the old one and failed for four minutes.", "editor")).not.toContain("generic_content");
  });
  it("one stray phrase in a long article is not enough", () => {
    const long = Array.from({ length: 30 }, (_, i) => `Step ${i}: we measured rotation latency at ${i * 3} ms on the staging cluster.`).join(" ");
    expect(ids(`${long} Let's dive in.`, "editor")).not.toContain("generic_content");
  });
  it("never runs in the post-publish audit, so stored audit scores stay comparable", () => {
    expect(ids(filler, "audit")).not.toContain("generic_content");
  });
  it("ignores filler inside quotes and code", () => {
    expect(ids("We tested rotation.\n\n> In today's fast-paced digital world, let's dive in to this game-changer.\n", "editor")).not.toContain("generic_content");
  });
});

// --- integration: a quality run stores the score ---------------------------------------------------------------------

describe("quality run (integration)", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  });
  afterEach(() => setDbForTests(undefined));

  it("compares the draft with the published corpus and stores the score with the run's checks", async () => {
    const published = "Karpenter replaced our Cluster Autoscaler last spring. We measured how long pending pods waited for a node before and after, on the same three-node cluster, and wrote down every surprise.";
    await db.insert(schema.post).values([
      { id: "00000000-0000-4000-8000-0000000000a1", collection: "blog", slug: "karpenter-spring", title: "Karpenter in spring", description: "d", category: "kubernetes", contentType: "mdx", authorId: "admin", status: "published", publishedAt: new Date("2026-01-01T00:00:00Z"), body: published },
      { id: "00000000-0000-4000-8000-0000000000a2", collection: "blog", slug: "karpenter-draft", title: "Karpenter again", description: "d", category: "kubernetes", contentType: "mdx", authorId: "admin", status: "draft", body: `${published}\n\n${LAB_ARTICLE}` },
    ]);
    const settings = await qsettings.getQualitySettings();
    const got = (await gatherFacts(db, { postId: "00000000-0000-4000-8000-0000000000a2" }, settings))!;
    expect(got.facts.corpusMatch).toMatchObject({ path: "/blog/karpenter-spring", containment: expect.any(Number) });
    expect(got.facts.corpusMatch!.containment).toBeGreaterThan(0.1);

    const created = await store.insertRun(db, { calendarId: null, postId: "00000000-0000-4000-8000-0000000000a2", contentHash: got.hash, postVersion: 1, trigger: "manual", requestedBy: "admin", pending: [] });
    await store.writeChecks(db, created.id, checks.ruleChecks(got.facts));
    const stored = await store.runChecks(db, created.id);
    const score = stored.find((c) => c.checkId === "originality_score")!;
    expect(score).toBeTruthy();
    expect(score.evidence).toMatchObject({ score: expect.any(Number), corpus: { path: "/blog/karpenter-spring" } });
    expect(stored.find((c) => c.checkId === "source_copying")!.status).toBe("skipped"); // no research on record
  });
});
