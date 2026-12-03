import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { loadContent } from "@/lib/content/load";
import { articleFacts, ARTICLE_RULES, containsKeyphrase, runArticleRules, type AuditInput } from "@/lib/seo-intel/article-rules";
import { auditArticle } from "@/lib/seo-intel/audit-article";
import { analyseArticle, editorArticleInput } from "@/lib/seo-intel/live-analysis";
import { fleschReadingEase, isPassive, proseOf, READABILITY, readabilityOf, sentencesOf, syllables, wordsOf } from "@/lib/seo-intel/prose";
import { auditArticle as auditBefore } from "./fixtures/audit/audit-article-before-d134";
import { freshDb } from "./db-helpers";
import { FIXTURES } from "./helpers";

/**
 * D-134: the live SEO and readability analysis in the post editor. The post-publish audit's rules moved into
 * article-rules.ts (pure, browser-safe) and the editor runs the same rules plus the keyphrase and readability ones;
 * the server audit's output is unchanged. The focus keyphrase is saved through the normal post save path.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const SITE_CONTENT = path.resolve(import.meta.dirname, "fixtures/site/content");

const base: AuditInput = {
  id: "a1",
  collection: "blog",
  slug: "kubernetes-ingress-guide",
  title: "A practical guide to Kubernetes ingress controllers",
  description: "How Kubernetes ingress controllers route traffic, which one to pick and how to run it safely in production.",
  body: "",
  category: "kubernetes",
  tags: [],
  contentType: "tutorial",
  seoTitle: null,
  seoDescription: null,
  featuredImage: { src: "/media/a/cover.png", alt: "Ingress diagram" },
  publishedAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: null,
  noindex: false,
  canonicalUrl: null,
};
const article = (over: Partial<AuditInput> = {}): AuditInput => ({ ...base, ...over });

/** Every article of both fixture sites, as the server audit sees them (content.ts / data.ts). */
function corpus(): AuditInput[] {
  return [FIXTURES, SITE_CONTENT].flatMap((root) =>
    loadContent(root).articles.map((a) => ({
      id: a.path,
      collection: a.collection,
      slug: a.slug,
      title: a.frontmatter.title,
      description: a.frontmatter.description,
      body: a.body,
      category: a.frontmatter.category,
      tags: a.frontmatter.tags,
      contentType: a.frontmatter.contentType,
      seoTitle: a.frontmatter.seoTitle ?? null,
      seoDescription: a.frontmatter.seoDescription ?? null,
      featuredImage: a.frontmatter.featuredImage ?? null,
      publishedAt: a.frontmatter.publishedAt ? new Date(a.frontmatter.publishedAt) : null,
      updatedAt: a.frontmatter.updatedAt ? new Date(a.frontmatter.updatedAt) : null,
      noindex: a.frontmatter.noindex ?? false,
      canonicalUrl: a.frontmatter.canonicalUrl ?? null,
    })),
  );
}

/** Inputs that trip every audit rule at least once. */
const edgeCases: AuditInput[] = [
  article({ title: "Short", seoDescription: "Too short." }),
  article({ seoTitle: "x".repeat(80), seoDescription: "y".repeat(200) }),
  article({ body: ["Intro.", "", "# Stray H1", "", "#### Skipped level", "", "![](/media/a.png)", "", '<img src="/media/b.png" alt="">', "", "See [gone](/blog/missing) and [docs](https://kubernetes.io/docs/) and [home](https://jithendar.com/blog/x?y=1#z)."].join("\n") }),
  article({ body: "word ".repeat(1200), contentType: "analysis", updatedAt: new Date("2024-01-01T00:00:00Z") }),
  article({ body: "```yaml\napiVersion: extensions/v1beta1\n```\n\nRun docker-compose up with Node 14 on Kubernetes 1.24.\n\n```\n# not a heading\n```", featuredImage: { src: "/media/c.png", alt: " " } }),
  article({ body: "## Only text\n\nNo code here. [a](/blog/a)", contentType: "opinion", noindex: true, canonicalUrl: "https://example.com/original", featuredImage: null }),
  article({ body: "| a | b |\n|---|---|\n| 1 | 2 |\n\n[x](/blog/x)", contentType: "analysis" }),
  article({ body: "" }),
  // Exactly 548 days before the second context's "now": on the freshness boundary (not flagged; a day later it is).
  article({ contentType: "analysis", publishedAt: new Date("2025-06-03T00:00:00Z"), body: "[x](/blog/x)" }),
  article({ contentType: "analysis", publishedAt: new Date("2025-06-02T23:59:59Z"), body: "[x](/blog/x)" }),
];

const contexts = [
  {},
  { knownPaths: new Set(["/", "/blog/a", "/blog/x"]), now: new Date("2026-12-03T00:00:00Z") },
  { knownPaths: new Set(["/"]), now: new Date("2027-12-03T00:00:00Z"), topQueries: ["how to set up ingress", "nginx vs traefik comparison"] },
];

describe("the server audit after the refactor (D-134)", () => {
  const inputs = [...corpus(), ...edgeCases];

  it("returns exactly what the code before the refactor returned, for every fixture article and edge case", () => {
    expect(inputs.length).toBeGreaterThan(15);
    for (const a of inputs) for (const ctx of contexts) expect(auditArticle(a, ctx)).toStrictEqual(auditBefore(a, ctx));
  });

  it("the edge cases trip every audit rule, so the comparison above covers each one", () => {
    const seen = new Set(inputs.flatMap((a) => contexts.flatMap((ctx) => auditArticle(a, ctx).findings.map((f) => f.check))));
    for (const r of ARTICLE_RULES.filter((x) => x.scope === "audit")) expect(seen, r.id).toContain(r.id);
  });

  it("never runs the editor rules, even with a focus keyphrase: scores and stored audits stay comparable", () => {
    const a = article({ focusKeyphrase: "service mesh", body: `${"This sentence was written to be long and passive on purpose by the people who were asked. ".repeat(40)}` });
    const audit = auditArticle(a);
    expect(audit).toStrictEqual(auditBefore(a));
    expect(audit.findings.map((f) => f.check).filter((c) => /keyphrase|sentence|passive|reading|paragraph|subheading|external/.test(c))).toEqual([]);
  });

  it("the editor runs the audit's own rules first, unchanged, then its own", () => {
    for (const a of inputs) {
      const audit = runArticleRules(articleFacts(a), {}, "audit");
      const editor = runArticleRules(articleFacts(a), {}, "editor");
      expect(editor.slice(0, audit.length)).toStrictEqual(audit);
    }
  });
});

describe("the shared rules have no server-only imports", () => {
  const SHARED = ["src/lib/seo-intel/article-rules.ts", "src/lib/seo-intel/prose.ts", "src/lib/seo-intel/live-analysis.ts", "src/components/admin/editor/useLiveAnalysis.ts", "src/components/admin/editor/SeoAnalysis.tsx"];
  const root = path.resolve(import.meta.dirname, "..");
  const resolve = (from: string, spec: string): string | null => {
    const base = spec.startsWith("@/") ? path.join(root, "src", spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
    if (!base) return null;
    for (const ext of [".ts", ".tsx", "/index.ts"]) if (fs.existsSync(base + ext)) return base + ext;
    return null;
  };

  it("follows every local import: no node: built-ins, server-only, database or next/server modules", () => {
    const seen = new Set<string>();
    const queue = SHARED.map((f) => path.join(root, f));
    const external = new Set<string>();
    while (queue.length) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const src = fs.readFileSync(file, "utf8");
      for (const m of src.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^"';]*?from\s+["']([^"']+)["']/gm)) {
        if (m[1]) continue; // type-only: erased
        const local = resolve(file, m[2]!);
        if (local) queue.push(local);
        else external.add(m[2]!);
      }
      for (const m of src.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) {
        const local = resolve(file, m[1]!);
        if (local) queue.push(local);
      }
    }
    const banned = [...external].filter((s) => s.startsWith("node:") || ["fs", "path", "crypto", "server-only", "next/server", "next/headers", "postgres", "drizzle-orm"].includes(s));
    expect(banned).toEqual([]);
    expect([...seen].map((f) => path.relative(root, f)).filter((f) => f.startsWith("src/db") || f.endsWith("audit-article.ts"))).toEqual([]);
  });
});

describe("prose extraction", () => {
  const body = [
    "Intro paragraph with `inline code` and a [link](/blog/x).",
    "",
    "## Setup",
    "",
    "```bash\nkubectl apply -f this-should-not-count.yaml\n```",
    "",
    "- First item.",
    "- Second item with **bold** text.",
    "",
    "> A quoted paragraph.",
    "",
    '<div class="raw">raw html words</div>',
    "",
    ':::callout{type="info"}\nCallout words are a directive.\n:::',
    "",
    "| table | cells |\n|---|---|\n| not | prose |",
    "",
    "![alt words](/media/a.png)",
    "",
    "### Details",
    "",
    "Last paragraph.",
  ].join("\n");

  it("keeps headings, paragraphs, list items and quotes; drops code, inline code, HTML, directives, tables and images", () => {
    const p = proseOf(body);
    expect(p.blocks).toEqual([
      { kind: "paragraph", text: "Intro paragraph with and a link." },
      { kind: "heading", level: 2, text: "Setup" },
      { kind: "paragraph", text: "First item." },
      { kind: "paragraph", text: "Second item with bold text." },
      { kind: "paragraph", text: "A quoted paragraph." },
      { kind: "heading", level: 3, text: "Details" },
      { kind: "paragraph", text: "Last paragraph." },
    ]);
    expect(p.paragraphs[0]).toBe("Intro paragraph with and a link.");
    expect(p.headings.map((h) => h.text)).toEqual(["Setup", "Details"]);
  });
});

describe("readability", () => {
  it("splits sentences after . ! ? before a capital, not after common abbreviations", () => {
    expect(sentencesOf("Kubernetes runs pods. It schedules them! Does it scale? Yes, e.g. Deployments do. Version 1.30 is out.")).toEqual([
      "Kubernetes runs pods.",
      "It schedules them!",
      "Does it scale?",
      "Yes, e.g. Deployments do.",
      "Version 1.30 is out.",
    ]);
    expect(wordsOf("Don't split server-side Node.js 1.30")).toEqual(["Don't", "split", "server-side", "Node.js", "1.30"]);
  });

  it("counts syllables like the seo-agent's news readability (vowel groups, silent final e)", () => {
    expect([syllables("cat"), syllables("make"), syllables("table"), syllables("free"), syllables("deployment"), syllables("Kubernetes"), syllables("2026")]).toEqual([1, 1, 2, 1, 3, 4, 1]);
  });

  it("computes Flesch reading ease with the documented formula", () => {
    expect(fleschReadingEase(100, 5, 150)).toBeCloseTo(206.835 - 1.015 * 20 - 84.6 * 1.5, 1);
    expect(fleschReadingEase(0, 0, 0)).toBeNull();
    const r = readabilityOf(proseOf("The cat sat on the mat. The dog ran to the cat."));
    expect(r).toMatchObject({ words: 12, sentences: 2, syllables: 12 });
    expect(r.readingEase).toBe(fleschReadingEase(12, 2, 12));
    expect(r.band).toBe("very easy");
  });

  it("flags long sentences, long paragraphs and long stretches without a subheading at the documented thresholds", () => {
    const long = `${"word ".repeat(READABILITY.sentenceWords + 1).trim()}.`;
    const short = "A short sentence.";
    expect(readabilityOf(proseOf([long, short, short, short].join(" "))).longSentenceShare).toBe(0.25);
    const para = (n: number) => `${"word ".repeat(n).trim()}.`;
    expect(readabilityOf(proseOf(para(READABILITY.paragraphWords))).longParagraphs).toEqual([]);
    expect(readabilityOf(proseOf(para(READABILITY.paragraphWords + 1))).longParagraphs).toHaveLength(1);
    const sections = readabilityOf(proseOf([para(140), para(140), "## Break", para(140), para(170), "## End", para(10)].join("\n\n")));
    expect(sections.longSections).toEqual([{ words: 310, after: "Break" }]);
    expect(readabilityOf(proseOf([para(140), para(170)].join("\n\n"))).longSections).toEqual([{ words: 310, after: null }]);
  });

  it("detects passive voice with a be/get + past participle heuristic", () => {
    for (const s of ["The image is built by CI.", "It was not deployed yet.", "The cluster has been rewritten twice.", "The token got rejected.", "Secrets are usually stored in Vault.", "Logs are being written."]) expect(isPassive(s), s).toBe(true);
    for (const s of ["CI builds the image.", "It is indeed fast.", "We need speed.", "The pod is ready.", "They were happy.", "It is a hundred lines."]) expect(isPassive(s), s).toBe(false);
  });
});

describe("focus keyphrase", () => {
  it("matches case-insensitively, on word boundaries, with hyphens and the slug form", () => {
    expect(containsKeyphrase("Running Kubernetes Ingress in production", "kubernetes ingress")).toBe(true);
    expect(containsKeyphrase("kubernetes-ingress-guide", "Kubernetes ingress")).toBe(true);
    expect(containsKeyphrase("A Kubernetes-ingress: setup", "kubernetes ingress")).toBe(true);
    expect(containsKeyphrase("ssg-isr-nextjs", "Next.js")).toBe(true);
    expect(containsKeyphrase("Server side rendering", "server-side rendering")).toBe(true);
    expect(containsKeyphrase("Kubernetes ingresses", "kubernetes ingress")).toBe(false);
    expect(containsKeyphrase("akubernetes ingress", "kubernetes ingress")).toBe(false);
    expect(containsKeyphrase("anything", "  ")).toBe(false);
  });

  it("checks the title, SEO title, meta description, slug, first paragraph and a subheading; never density", () => {
    const body = "Kubernetes ingress decides how traffic gets in.\n\n## Choosing a Kubernetes ingress controller\n\nMore text.";
    const all = analyseArticle(article({ focusKeyphrase: "Kubernetes ingress", body }));
    expect(all.checks.filter((c) => c.group === "keyphrase").map((c) => [c.id, c.status])).toEqual([
      ["keyphrase_title", "good"],
      ["keyphrase_seo_title", "good"],
      ["keyphrase_description", "good"],
      ["keyphrase_slug", "good"],
      ["keyphrase_intro", "good"],
      ["keyphrase_subheading", "good"],
    ]);
    const none = analyseArticle(article({ focusKeyphrase: "service mesh", body: "Intro without it.\n\n## Other words\n\nText." }));
    expect(Object.fromEntries(none.checks.filter((c) => c.group === "keyphrase").map((c) => [c.id, c.status]))).toEqual({
      keyphrase_title: "problem",
      keyphrase_seo_title: "problem",
      keyphrase_description: "problem",
      keyphrase_slug: "suggestion",
      keyphrase_intro: "problem",
      keyphrase_subheading: "problem",
    });
    // The SEO title and description fall back to the title and summary when empty, and win when set.
    const seo = analyseArticle(article({ focusKeyphrase: "service mesh", seoTitle: "Service mesh basics", seoDescription: "What a service mesh does." }));
    expect(seo.checks.find((c) => c.id === "keyphrase_seo_title")!.status).toBe("good");
    expect(seo.checks.find((c) => c.id === "keyphrase_title")!.status).toBe("problem");
    expect(seo.checks.find((c) => c.id === "keyphrase_description")!.status).toBe("good");
    for (const a of [all, none, seo]) expect(a.findings.map((f) => f.check).join(" ")).not.toMatch(/density/);
  });

  it("without a keyphrase there are no keyphrase checks at all", () => {
    expect(analyseArticle(article({ body: "Text." })).checks.filter((c) => c.group === "keyphrase")).toEqual([]);
    expect(editorArticleInput({ ...base, publishedAt: null, updatedAt: null, focusKeyphrase: "   " }).focusKeyphrase).toBeNull();
  });
});

describe("the editor checklist", () => {
  it("labels the audit's own findings and the readability checks, with what passed", () => {
    const body = ["# Second H1", "", "Intro.", "", "#### Skip", "", "![](/media/a.png)", "", "Read [docs](https://kubernetes.io/docs/)."].join("\n");
    const a = analyseArticle(article({ body, featuredImage: null }));
    const status = Object.fromEntries(a.checks.map((c) => [c.id, c.status]));
    expect(status).toMatchObject({
      title_length: "good",
      meta_description: "good",
      h1_in_body: "problem",
      heading_skip: "suggestion",
      alt_text: "problem",
      internal_links: "problem",
      external_links: "good",
      structured_data: "suggestion",
      reading_ease: "good",
    });
    expect(a.counts).toMatchObject({ internalLinks: 0, externalLinks: 1, images: 1 });
    expect(a.checks.find((c) => c.id === "external_links")!.message).toBe("1 link to other sites.");
    // The tutorial without code is an audit finding outside the checklist's names: listed under "other".
    expect(a.other.map((f) => f.check)).toEqual(["code_examples"]);
    expect(a.counts.problems).toBe(a.checks.filter((c) => c.status === "problem").length + 1);
  });

  it("an empty body is 'not checked yet' for readability, not a pass or a problem", () => {
    const a = analyseArticle(article({ body: "" }));
    expect(a.checks.filter((c) => c.group === "readability").map((c) => c.status)).toEqual(["none", "none", "none", "none", "none"]);
  });

  it("long, passive, hard prose is flagged; the messages name the thresholds", () => {
    const sentence = "The configuration was considerably complicated by organisational responsibilities that were distributed inconsistently across numerous independent infrastructure departments.";
    const a = analyseArticle(article({ body: `${sentence} ${sentence}`.repeat(3) }));
    const byId = Object.fromEntries(a.checks.map((c) => [c.id, c]));
    expect(byId.sentence_length!.status).toBe("problem");
    expect(byId.passive_voice!.status).toBe("problem");
    expect(byId.reading_ease!.status).toBe("problem");
    expect(byId.reading_ease!.message).toMatch(/Flesch reading ease -?\d/);
    expect(byId.passive_voice!.message).toMatch(/aim for at most 10%/);
  });
});

// --- The focus keyphrase on the post row --------------------------------------------------------------------------

describe("the focus keyphrase is saved through the normal post save path", () => {
  type Actor = import("@/lib/posts").Actor;
  const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
  const valid = {
    collection: "blog",
    slug: "a-keyphrase-post",
    title: "A post with a focus keyphrase in the admin",
    description: "A description that is comfortably longer than fifty characters for the schema.",
    body: "## Hello\n\nBody text.",
    category: "kubernetes",
    tags: ["kubernetes"],
    contentType: "tutorial",
    status: "draft",
  };
  let db: Db;
  beforeEach(async () => {
    vi.stubEnv("CONTENT_DIR", "");
    db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "admin", email: "admin@example.com", role: "admin" });
    await db.insert(schema.authorProfile).values({ userId: "admin", slug: "jithendar-dharmapuri", displayName: "Admin" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setDbForTests(undefined);
  });

  it("stores it trimmed, keeps it when a save omits it, records it in revisions, and is no visible change", async () => {
    const { createPost, updatePost, visibleChange } = await import("@/lib/posts");
    const { rowToForm } = await import("@/lib/post-form");
    const { listRevisions, getRevision } = await import("@/lib/revisions");
    const created = await createPost(admin, valid);
    expect(created.focusKeyphrase).toBeNull();
    expect(rowToForm(created).focusKeyphrase).toBeNull();
    const set = await updatePost(admin, created.id, { ...rowToForm(created), focusKeyphrase: "  kubernetes ingress " }, { baseVersion: created.version, incompleteDrafts: true });
    expect(set.focusKeyphrase).toBe("kubernetes ingress");
    expect(rowToForm(set).focusKeyphrase).toBe("kubernetes ingress");
    const [latest] = await listRevisions("post", created.id);
    expect((await getRevision("post", created.id, latest!.id)).payload).toMatchObject({ focusKeyphrase: "kubernetes ingress" });
    expect(visibleChange(created, set)).toBe(false);
    // A save that does not mention it (the API, an SEO draft, bulk SEO editing) keeps it.
    expect((await updatePost(admin, created.id, { title: "A post with a focus keyphrase and a new title" })).focusKeyphrase).toBe("kubernetes ingress");
    // Clearing the field stores null.
    expect((await updatePost(admin, created.id, { focusKeyphrase: "" })).focusKeyphrase).toBeNull();
    // It is not frontmatter: the strict content schema never sees it, so a published post still validates.
    const published = await updatePost(admin, created.id, { focusKeyphrase: "kubernetes", status: "published", publishedAt: "2026-11-01T09:00:00+05:30" });
    expect(published.status).toBe("published");
    expect(published.focusKeyphrase).toBe("kubernetes");
  });

  it("refuses a keyphrase longer than the field allows", async () => {
    const { createPost } = await import("@/lib/posts");
    const { FOCUS_KEYPHRASE_MAX } = await import("@/lib/seo/field-limits");
    await expect(createPost(admin, { ...valid, focusKeyphrase: "k".repeat(FOCUS_KEYPHRASE_MAX + 1) })).rejects.toThrow(/at most/);
  });
});
