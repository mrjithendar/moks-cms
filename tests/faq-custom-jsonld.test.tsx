import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { fidelity, parseMarkdown, serializeMarkdown } from "@/lib/editor/markdown";
import { buildFaqSource, FAQ_DEFAULT_TITLE, faqDraftProblem, parseFaqSource } from "@/lib/mdx/faq";
import { extractFaq, faqItems } from "@/lib/mdx/faq-markup";
import { markdownToHtml } from "@/lib/mdx/html";
import { CUSTOM_JSONLD_MAX_BYTES, pageNodeIds, parseCustomJsonLd } from "@/lib/seo/custom-jsonld";
import { serializeJsonLd } from "@/lib/seo/jsonld";
import { structuredDataSummary } from "@/lib/seo/structured-data-checks";
import { freshDb } from "./db-helpers";

/**
 * D-130: the FAQ block (a body shortcode rendered as a visible section and FAQPage JSON-LD from the same parse) and
 * per-post custom JSON-LD (allowed types, 16 KiB, never the page's own nodes), with the checks in the save path, the
 * editor, the article page, the post's insights, the technical audit and the post-publish live check.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const PAGE = "https://jithendar.com/blog/upgrades";
const FAQ = [
  ':::faq{title="Upgrade questions"}',
  "A short introduction.",
  "",
  "### How long does an upgrade take?",
  "",
  "About **ten minutes** per node. See [the guide](/blog/x) and `kubectl drain`.",
  "",
  "- cordon",
  "- drain",
  "",
  "### Can I skip a minor version?",
  "",
  "No. Upgrade one minor version at a time.",
  "",
  "### A question nobody answered?",
  ":::",
].join("\n");
const BODY = `## Before you start\n\nSome text.\n\n${FAQ}\n\nThe end.`;

describe("FAQ block: the page and FAQPage come from the same parse", () => {
  it("renders an accessible section: an H2 title, each question an H3 with its answer under it", async () => {
    const html = await markdownToHtml(BODY);
    expect(html).toContain('<section class="shortcode-faq"><h2 id="upgrade-questions">Upgrade questions</h2><p>A short introduction.</p>');
    expect(html).toContain('<div class="faq-item"><h3 id="how-long-does-an-upgrade-take">How long does an upgrade take?</h3><div class="faq-answer"><p>About <strong>ten minutes</strong>');
    expect(html).toContain('<h3 id="a-question-nobody-answered">A question nobody answered?</h3></div>');
    expect(html).not.toContain(":::");
  });

  it("lists answered questions with their answers as HTML Google shows, and the unanswered one apart", () => {
    const [block] = extractFaq(BODY);
    expect(block!.title).toBe("Upgrade questions");
    expect(block!.items.map((i) => i.question)).toEqual(["How long does an upgrade take?", "Can I skip a minor version?"]);
    // <code> is unwrapped (Google ignores it), site links become absolute, lists stay.
    expect(block!.items[0]!.answerHtml).toBe('<p>About <strong>ten minutes</strong> per node. See <a href="https://jithendar.com/blog/x">the guide</a> and kubectl drain.</p>\n<ul>\n<li>cordon</li>\n<li>drain</li>\n</ul>');
    expect(block!.unanswered).toEqual(["A question nobody answered?"]);
  });

  it("compileMdx (the article page) returns the same FAQ as extractFaq (insights, live check)", async () => {
    const { compileMdx } = await import("@/lib/mdx/compile");
    expect((await compileMdx(BODY)).faq).toEqual(extractFaq(BODY));
    expect((await compileMdx("No FAQ here.")).faq).toEqual([]);
  });

  it("defaults the title, keeps nested shortcodes in answers with a longer fence, and leaves misplaced ones as text", async () => {
    const nested = '::::faq\n### Is it safe?\n\n:::callout{type="warning" title="Careful"}\nBack up first.\n:::\n::::';
    const [block] = extractFaq(nested);
    expect(block!.title).toBe(FAQ_DEFAULT_TITLE);
    expect(block!.items[0]!.answerHtml).toBe("<div><p>Careful</p><p>Back up first.</p></div>");
    expect(await markdownToHtml("::faq")).toBe("<p></p>");
  });

  it("is kept byte for byte by the visual editor (a protected block), so the round trip is exact", () => {
    const doc = parseMarkdown(BODY);
    expect(doc.content!.filter((n) => n.type === "protectedBlock").map((n) => n.attrs!.source)).toEqual([FAQ]);
    expect(serializeMarkdown(doc)).toBe(BODY);
    expect(fidelity(BODY)).toEqual({ lossless: true });
  });

  it("the editor's form reads a block, writes the same questions back, and refuses what would break the block", () => {
    const draft = parseFaqSource(FAQ)!;
    expect(draft).toEqual({
      title: "Upgrade questions",
      intro: "A short introduction.",
      items: [
        { question: "How long does an upgrade take?", answer: "About **ten minutes** per node. See [the guide](/blog/x) and `kubectl drain`.\n\n- cordon\n- drain" },
        { question: "Can I skip a minor version?", answer: "No. Upgrade one minor version at a time." },
        { question: "A question nobody answered?", answer: "" },
      ],
    });
    const answered = { ...draft, items: draft.items.slice(0, 2) };
    const source = buildFaqSource(answered);
    expect(parseFaqSource(source)).toEqual(answered);
    expect(extractFaq(source)[0]!.items.map((i) => i.question)).toEqual(["How long does an upgrade take?", "Can I skip a minor version?"]);
    expect(buildFaqSource({ title: FAQ_DEFAULT_TITLE, intro: "", items: [{ question: "Q?", answer: "A." }] })).toBe(":::faq\n### Q?\n\nA.\n:::");
    // An answer with a container shortcode gets a longer outer fence.
    expect(buildFaqSource({ title: FAQ_DEFAULT_TITLE, intro: "", items: [{ question: "Q?", answer: ":::callout\nx\n:::" }] })).toMatch(/^::::faq\n[\s\S]*\n::::$/);
    expect(faqDraftProblem({ ...answered, items: [{ question: "Q?", answer: "" }] })).toMatch(/no answer/);
    expect(faqDraftProblem({ ...answered, items: [{ question: "Q?", answer: "Text\n## Not allowed" }] })).toMatch(/heading/);
    expect(faqDraftProblem({ ...answered, items: [{ question: "Q?", answer: "```md\n## fine in code\n```" }] })).toBeNull();
    expect(parseFaqSource(':::faq{title="x" other="y"}\n### Q\nA\n:::')).toBeNull();
  });
});

describe("custom JSON-LD rules", () => {
  const ids = pageNodeIds({ pageUrl: PAGE, siteUrl: "https://jithendar.com", authorUrl: "https://jithendar.com/authors/writer" });
  const howTo = { "@type": "HowTo", "@id": `${PAGE}#howto`, name: "Upgrade a cluster", step: [{ "@type": "HowToStep", text: "Drain the node." }], author: { "@type": "Person", name: "Someone" } };

  it("accepts allowed types as an object, a list or a @graph, and adds the schema.org context", () => {
    const one = parseCustomJsonLd(JSON.stringify(howTo), ids);
    expect(one).toMatchObject({ ok: true, types: ["HowTo"], nodes: [{ "@context": "https://schema.org", "@type": "HowTo", name: "Upgrade a cluster" }] });
    expect(parseCustomJsonLd(JSON.stringify([howTo, { "@type": ["SoftwareSourceCode"], codeRepository: "https://github.com/x/y" }]), ids)).toMatchObject({ ok: true, types: ["HowTo", "SoftwareSourceCode"] });
    expect(parseCustomJsonLd(JSON.stringify({ "@context": "https://schema.org", "@graph": [howTo] }), ids)).toMatchObject({ ok: true, types: ["HowTo"] });
    expect(parseCustomJsonLd("  ", ids)).toEqual({ ok: true, nodes: [], types: [], bytes: 0 });
  });

  it.each([
    ["not JSON", "{oops", /not valid JSON/],
    ["no @type", '{"name":"x"}', /needs an "@type"/],
    ["a page-owned type", '{"@type":"BlogPosting","headline":"x"}', /article's own node/],
    ["FAQPage", '{"@type":"FAQPage"}', /FAQ block/],
    ["Organization", '{"@type":"Organization","name":"x"}', /publisher/],
    ["a type outside the list", '{"@type":"Recipe"}', /not allowed in custom JSON-LD/],
    ["the article's @id", `{"@type":"HowTo","@id":"${PAGE}#article"}`, /own article node/],
    ["a relative @id resolving to the article", '{"@type":"HowTo","@id":"#article"}', /own article node/],
    ["the page URL with a trailing slash", `{"@type":"HowTo","@id":"${PAGE}/"}`, /own page URL/],
    ["a nested reference redefining the publisher", '{"@type":"Review","author":{"@id":"https://jithendar.com/#organization","name":"x"}}', /publisher node/],
    ["the author's node", '{"@type":"Review","author":{"@id":"https://jithendar.com/authors/writer#person"}}', /author node/],
    ["@reverse", '{"@type":"HowTo","@reverse":{"hasPart":{"@id":"https://x.dev/a"}}}', /"@reverse" is not allowed/],
    ["a nested @context", '{"@type":"HowTo","step":{"@context":"https://example.com","name":"x"}}', /only once, at the top/],
    ["another vocabulary", '{"@context":"https://example.com/vocab","@type":"HowTo"}', /must be "https:\/\/schema.org"/],
  ])("refuses %s", (_name, text, error) => {
    const r = parseCustomJsonLd(text, ids);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).toMatch(error);
  });

  it("caps the size (16 KiB) and the depth", () => {
    const big = JSON.stringify({ "@type": "HowTo", name: "x".repeat(CUSTOM_JSONLD_MAX_BYTES) });
    expect(parseCustomJsonLd(big, ids)).toMatchObject({ ok: false, error: expect.stringMatching(/the limit is 16 KB/) });
    let deep: Record<string, unknown> = { name: "x" };
    for (let i = 0; i < 20; i++) deep = { "@type": "HowToStep", itemListElement: deep };
    expect(parseCustomJsonLd(JSON.stringify({ "@type": "HowTo", step: deep }), ids)).toMatchObject({ ok: false, error: expect.stringMatching(/nested more than/) });
  });

  it("is serialised with < escaped, so a value cannot close the script tag", () => {
    const r = parseCustomJsonLd(JSON.stringify({ "@type": "HowTo", name: "</script><script>alert(1)</script>" }), ids);
    expect(r.ok && serializeJsonLd(r.nodes)).not.toContain("</script>");
  });
});

/** The page as the live check and the audit fetch it: visible body plus JSON-LD scripts. */
async function page(body: string, ld: unknown[], custom?: unknown) {
  const html = (await markdownToHtml(body)).replace(/(<a [^>]*>[^<]*<\/a>)/g, '$1<span class="sr-only"> (opens in a new tab)</span>');
  const scripts = `<script type="application/ld+json">${serializeJsonLd(ld as never)}</script>${custom ? `<script type="application/ld+json" data-jsonld="custom">${serializeJsonLd(custom as never)}</script>` : ""}`;
  return `<!doctype html><html><head><title>T</title><link rel="canonical" href="${PAGE}">${scripts}</head><body><main>${html}</main></body></html>`;
}

describe("served-page checks (technical audit and live check share them)", () => {
  it("passes FAQPage built by the site and finds questions or answers that are not on the page", async () => {
    const { faqPageLd } = await import("@/lib/seo/jsonld");
    const ld = faqPageLd("/blog/upgrades", extractFaq(BODY))!;
    expect(ld).toMatchObject({ "@type": "FAQPage", "@id": `${PAGE}#faq`, mainEntity: [{ "@type": "Question", name: "How long does an upgrade take?" }, { name: "Can I skip a minor version?" }] });
    const good = structuredDataSummary(await page(BODY, [ld]), PAGE);
    expect(good).toEqual({ faqQuestions: 2, customBlocks: 0, customTypes: [], problems: [] });

    const changed = structuredClone(ld) as unknown as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
    changed.mainEntity[0]!.name = "A question the page does not show?";
    changed.mainEntity[1]!.acceptedAnswer.text = "<p>Yes, any time.</p>";
    const bad = structuredDataSummary(await page(BODY, [changed]), PAGE);
    expect(bad.problems.map((p) => p.message)).toEqual([
      expect.stringMatching(/question "A question the page does not show\?" is not shown on the page/),
      expect.stringMatching(/answer to "Can I skip a minor version\?" is not the answer shown/),
    ]);
    expect(structuredDataSummary(await page(BODY, [{ "@type": "FAQPage", mainEntity: [] }, ld]), PAGE).problems.map((p) => p.message)).toEqual([expect.stringMatching(/no questions/), expect.stringMatching(/2 FAQPage nodes/)]);
  });

  it("checks custom JSON-LD blocks with the save rules", async () => {
    const ok = structuredDataSummary(await page("Text.", [{ "@type": "BlogPosting" }], [{ "@context": "https://schema.org", "@type": "HowTo", name: "x" }]), PAGE);
    expect(ok).toMatchObject({ customBlocks: 1, customTypes: ["HowTo"], problems: [] });
    const bad = structuredDataSummary(await page("Text.", [{ "@type": "BlogPosting" }], [{ "@type": "BlogPosting", "@id": `${PAGE}#article` }]), PAGE);
    expect(bad.problems).toEqual([{ check: "custom_schema", severity: "error", message: expect.stringMatching(/article's own node/) }]);
  });

  it("the technical audit reports them per page", async () => {
    const { checkPages, parsePage } = await import("@/lib/seo-intel/technical");
    const origin = new URL("https://jithendar.com");
    const html = await page("Text.", [{ "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "Not on the page?", acceptedAnswer: { "@type": "Answer", text: "No." } }] }], [{ "@type": "Recipe" }]);
    const info = parsePage({ url: PAGE, finalUrl: PAGE, status: 200, headers: { "content-type": "text/html" }, body: html, redirects: [], truncated: false }, origin);
    expect(info.ldProblems!.map((p) => p.check)).toEqual(["faq_schema", "custom_schema"]);
    const issues = checkPages(new Map([[PAGE, info]]), new Set(), origin);
    expect(issues.filter((i) => i.check === "faq_schema" || i.check === "custom_schema").map((i) => [i.check, i.severity])).toEqual([["faq_schema", "error"], ["custom_schema", "error"]]);
  });

  it("the post-publish live check covers FAQPage and custom JSON-LD and expects what the post has", async () => {
    const pub = await import("@/lib/seo-intel/publish");
    const { faqPageLd } = await import("@/lib/seo/jsonld");
    const ld = faqPageLd("/blog/upgrades", extractFaq(BODY))!;
    const custom = [{ "@context": "https://schema.org", "@type": "HowTo", name: "x" }];
    const html = await page(BODY, [{ "@type": "BlogPosting" }, ld], custom);
    const check = (h: string, structured?: { faqQuestions: number; customTypes: string[] }) => pub.verifyHtml(h, 200, {}, { url: PAGE, title: "T", structured }, true).find((c) => c.key === "structured_data")!;
    expect(check(html, { faqQuestions: 2, customTypes: ["HowTo"] })).toEqual({ key: "structured_data", ok: true, detail: "FAQPage with 2 question(s), custom JSON-LD (HowTo)" });
    expect(check(html, { faqQuestions: 3, customTypes: ["HowTo"] })).toMatchObject({ ok: false, detail: expect.stringMatching(/lists 2 question\(s\); the post's FAQ block has 3/) });
    expect(check(await page(BODY, [{ "@type": "BlogPosting" }, ld]), { faqQuestions: 2, customTypes: ["HowTo"] })).toMatchObject({ ok: false, detail: expect.stringMatching(/custom JSON-LD \(HowTo\) is not on the page/) });
    expect(check(await page("Text.", [{ "@type": "BlogPosting" }]))).toEqual({ key: "structured_data", ok: true, detail: "no FAQPage or custom JSON-LD" });
    // Expected from the post: only the FAQ readers see (the public part of a members-only post) and valid custom JSON-LD.
    expect(await pub.expectedStructured({ body: BODY, custom_json_ld: JSON.stringify(custom[0]) }, PAGE)).toEqual({ faqQuestions: 2, customTypes: ["HowTo"] });
    expect(await pub.expectedStructured({ body: BODY, custom_json_ld: '{"@type":"Recipe"}' }, PAGE)).toEqual({ faqQuestions: 2, customTypes: [] });
  });
});

describe("insights: structured data checks", () => {
  it("reports the FAQ block, unanswered and members-only questions, and the custom JSON-LD", async () => {
    const { faqAndCustomChecks } = await import("@/lib/seo-intel/article-panel");
    const base = { url: PAGE, canonicalUrl: null, membersOnly: false, previewPercent: 30, customJsonLd: null, authorSlug: "writer" };
    expect(faqAndCustomChecks({ ...base, body: "Text." })).toEqual([
      { check: "FAQPage: no FAQ block (optional: Insert block → FAQ)", ok: true },
      { check: "Custom JSON-LD: none (optional: Search appearance in the editor)", ok: true },
    ]);
    const withFaq = faqAndCustomChecks({ ...base, body: BODY, customJsonLd: '{"@type":"HowTo","name":"x"}' });
    expect(withFaq).toEqual([
      { check: "FAQPage: 2 question(s) with answers, built from the FAQ section readers see", ok: true },
      { check: 'FAQ: 1 question(s) without an answer are shown but left out of FAQPage ("A question nobody answered?")', ok: false },
      { check: expect.stringMatching(/^Custom JSON-LD: HowTo \(0\.0 of 16 KB\)/), ok: true },
    ]);
    // Members only: a FAQ behind the cut is not on the public page, so it is not in FAQPage either.
    const gated = faqAndCustomChecks({ ...base, membersOnly: true, previewPercent: 5, body: `${"Opening paragraph. ".repeat(40)}\n\n${"More text. ".repeat(40)}\n\n${FAQ}` });
    expect(gated[0]).toEqual({ check: "FAQPage: 0 question(s) with answers, built from the FAQ section readers see", ok: false });
    expect(gated[2]).toEqual({ check: expect.stringMatching(/2 question\(s\) are in the members-only part/), ok: false });
    expect(faqAndCustomChecks({ ...base, body: "x", customJsonLd: '{"@type":"HowTo","@id":"https://jithendar.com/authors/writer#person"}' }).at(-1)).toEqual({ check: expect.stringMatching(/^Custom JSON-LD is left out of the page: .*author node/), ok: false });
  });
});

describe("save path and the article page", () => {
  const admin = { id: "admin", role: "admin" as const, label: "admin@example.com" };
  const post = {
    collection: "blog",
    slug: "upgrades",
    title: "Upgrading a Kubernetes cluster safely",
    description: "A description that is comfortably longer than fifty characters for the schema.",
    body: BODY,
    category: "kubernetes",
    contentType: "tutorial",
    status: "draft",
  };
  let db: Db;
  beforeEach(async () => {
    vi.stubEnv("CONTENT_DIR", "");
    delete process.env.CONTENT_DIR;
    db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    await db.insert(schema.authorProfile).values({ userId: "admin", slug: "writer", displayName: "Writer" });
    (await import("@/lib/content")).invalidateContent();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setDbForTests(undefined);
  });

  it("stores valid custom JSON-LD; an invalid one is a note on a draft and blocks publishing", async () => {
    const { createPost, publishPost, PostError } = await import("@/lib/posts");
    const valid = await createPost(admin, { ...post, customJsonLd: '  {"@type":"HowTo","name":"Upgrade"}  ' }, { incompleteDrafts: true });
    expect(valid.customJsonLd).toBe('{"@type":"HowTo","name":"Upgrade"}');
    expect(valid.warnings ?? []).toEqual([]);

    const draft = await createPost(admin, { ...post, slug: "upgrades-2", customJsonLd: '{"@type":"BlogPosting"}' }, { incompleteDrafts: true });
    expect(draft.warnings).toEqual([expect.stringMatching(/^customJsonLd: "@type" BlogPosting is the article's own node/)]);
    await expect(publishPost(admin, draft.id, {})).rejects.toBeInstanceOf(PostError);
    await expect(publishPost(admin, draft.id, {})).rejects.toMatchObject({ issues: [expect.stringMatching(/^customJsonLd: /)] });
    // The page's own article id is refused too (here as the API would send it: strict, so it throws).
    await expect(createPost(admin, { ...post, slug: "upgrades-3", customJsonLd: '{"@type":"HowTo","@id":"https://jithendar.com/blog/upgrades-3#article"}' })).rejects.toMatchObject({ issues: [expect.stringMatching(/own article node/)] });
  });

  it("the article page emits the article with its @id, FAQPage from the rendered FAQ, and custom JSON-LD in its own script", async () => {
    const { createPost, publishPost } = await import("@/lib/posts");
    const row = await createPost(admin, { ...post, customJsonLd: '{"@type":"HowTo","name":"Upgrade"}' }, { incompleteDrafts: true });
    await publishPost(admin, row.id, {});
    const { getPublishedArticle, getAuthor, invalidateContent } = await import("@/lib/content");
    invalidateContent();
    const article = (await getPublishedArticle("blog", "upgrades"))!;
    expect(article.frontmatter.customJsonLd).toBe('{"@type":"HowTo","name":"Upgrade"}');
    const author = (await getAuthor(article.frontmatter.author))!;
    const { ArticleView } = await import("@/lib/pages/article");
    const { JsonLd } = await import("@/components/JsonLd");
    const tree = elements(await ArticleView({ article, author, collection: "blog" }));
    const scripts = tree.filter((el) => el.type === JsonLd).map((el) => el.props as { data: Record<string, unknown>[]; custom?: boolean });
    expect(scripts).toHaveLength(2);
    expect(scripts[0]!.data.map((n) => n["@type"])).toEqual(["BlogPosting", "BreadcrumbList", "FAQPage"]);
    expect(scripts[0]!.data[0]!["@id"]).toBe(`${PAGE}#article`);
    expect((scripts[0]!.data[2]!.mainEntity as unknown[]).length).toBe(faqItems(extractFaq(BODY)).length);
    expect(scripts[1]).toEqual({ custom: true, data: [{ "@context": "https://schema.org", "@type": "HowTo", name: "Upgrade" }] });

    // A value a later rule refuses is left out of the page; the post stays on the site.
    await db.update(schema.post).set({ customJsonLd: '{"@type":"Organization"}' });
    invalidateContent();
    const again = (await getPublishedArticle("blog", "upgrades"))!;
    expect(again).toBeDefined();
    const tree2 = elements(await ArticleView({ article: again, author, collection: "blog" }));
    expect(tree2.filter((el) => el.type === JsonLd)).toHaveLength(1);
    onTestFinished(() => invalidateContent());
  });
});

describe("editor UI", () => {
  it("the FAQ form shows the block's questions with labelled fields", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { FaqDialog } = await import("@/components/admin/editor/FaqDialog");
    const html = renderToStaticMarkup(<FaqDialog initial={parseFaqSource(FAQ)!} applyLabel="Apply" onClose={() => {}} onApply={() => {}} />);
    expect(html).toContain('role="dialog"');
    for (const label of ["Section title", "Introduction", "Question 1", "Question 3", "Add a question"]) expect(html).toContain(label);
    expect(html).toContain('id="faq-q-0"');
    expect(html).toContain('value="How long does an upgrade take?"');
    expect(html).toContain('<label for="faq-a-1"');
  });

  it("the custom JSON-LD field says what is wrong, or what it adds", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { CustomJsonLdField } = await import("@/components/admin/editor/CustomJsonLdField");
    const field = (value: string | null) => renderToStaticMarkup(<CustomJsonLdField value={value} onChange={() => {}} path="/blog/upgrades" canonical={null} />);
    expect(field(null)).toContain("Allowed types: HowTo, SoftwareSourceCode");
    expect(field('{"@type":"HowTo","name":"x"}')).toContain("Valid: adds HowTo");
    const bad = field('{"@type":"NewsArticle"}');
    expect(bad).toContain('id="customJsonLd-error"');
    expect(bad).toContain('aria-invalid="true"');
    expect(bad).toMatch(/NewsArticle is the article(&#x27;|')s own node/);
  });
});

/** Every element in a rendered tree (async child components are not invoked). */
function elements(node: unknown, out: { type: unknown; props: Record<string, unknown> }[] = []) {
  if (Array.isArray(node)) node.forEach((n) => elements(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    const el = node as { type: unknown; props: Record<string, unknown> };
    out.push(el);
    elements(el.props.children, out);
  }
  return out;
}
