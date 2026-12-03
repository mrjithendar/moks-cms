/**
 * Custom JSON-LD per post (D-130): extra schema.org nodes an author adds in the editor's Search appearance panel, for
 * things the site does not describe by itself (a how-to, the code, a course, an event, a dataset …). The site's own
 * nodes (the article, FAQPage, breadcrumbs, the publisher and the author) come from the post's fields and body; custom
 * JSON-LD can only add nodes beside them, never change them:
 *
 * - valid JSON, at most `CUSTOM_JSONLD_MAX_BYTES` (16 KiB, a technical cap that keeps the page small; a long HowTo is
 *   a few KiB) and `CUSTOM_JSONLD_MAX_DEPTH` levels deep;
 * - one object, a list of objects, or `{"@context": …, "@graph": [ … ]}`; every top-level node has an `@type` from
 *   `CUSTOM_JSONLD_TYPES` (types of the page's own nodes are refused by name, with where they come from);
 * - `@context` only at the top and only schema.org; only the keywords @context, @type, @id, @value, @language, @list
 *   (no @reverse, @graph inside a node, @included or @nest, which could attach properties to the page's nodes);
 * - no `@id` (at any depth, relative ones resolved against the page) equal to one of the page's own node ids:
 *   `pageNodeIds()`.
 *
 * Checked when a post is saved (lib/posts.ts: blocks publishing, a "to fix" note on a draft), in the editor as you
 * type, when the page is rendered (an invalid value is left out), in the post's insights, the technical audit and
 * the post-publish live check. Emitted as its own `<script type="application/ld+json" data-jsonld="custom">` through
 * serializeJsonLd. Pure: the editor runs it in the browser.
 */
export const CUSTOM_JSONLD_MAX_BYTES = 16 * 1024;
export const CUSTOM_JSONLD_MAX_DEPTH = 12;

/** schema.org types a post may add. Each describes something an article can be about or contain. */
export const CUSTOM_JSONLD_TYPES = [
  "HowTo",
  "SoftwareSourceCode",
  "SoftwareApplication",
  "WebApplication",
  "Course",
  "LearningResource",
  "Event",
  "Dataset",
  "VideoObject",
  "Review",
  "ClaimReview",
  "Product",
  "Book",
  "ItemList",
  "DefinedTermSet",
  "Quiz",
] as const;

/** Types the page builds itself, refused with a pointer to where they come from. */
const PAGE_OWNED: Record<string, string> = {
  Article: "the article's own node, built from the post's fields",
  BlogPosting: "the article's own node, built from the post's fields",
  NewsArticle: "the article's own node, built from the post's fields",
  TechArticle: "an article node; the article's own node is built from the post's fields",
  ScholarlyArticle: "an article node; the article's own node is built from the post's fields",
  Report: "an article node; the article's own node is built from the post's fields",
  CreativeWork: "a project's own node, built from the post's fields",
  WebPage: "the page itself",
  WebSite: "the site's own node",
  FAQPage: "made by the FAQ block in the body (Insert block → FAQ), from what the page shows",
  QAPage: "a kind of page; use the FAQ block in the body for questions and answers",
  ProfilePage: "an author page's own node",
  Organization: "the publisher, built from the site settings",
  Person: "the author, built from the author profile",
  BreadcrumbList: "built from the page's breadcrumbs",
};

const KEYWORDS = new Set(["@context", "@type", "@id", "@value", "@language", "@list"]);
const SCHEMA_ORG = /^https?:\/\/schema\.org\/?$/;
/** Fragments of the page's own nodes: the article (`articleLd`) and FAQPage (`faqPageLd`). */
export const ARTICLE_FRAGMENT = "#article";
export const FAQ_FRAGMENT = "#faq";

export type JsonLdNode = { "@context": "https://schema.org"; "@type": string | string[]; [key: string]: unknown };
export type CustomJsonLd = { ok: true; nodes: JsonLdNode[]; types: string[]; bytes: number } | { ok: false; error: string };
/** The page's URL (relative @ids resolve against it) and the ids of the nodes the page builds itself. */
export type PageIds = { pageUrl: string; ids: { id: string; what: string }[] };

/** The ids a post's page uses for its own nodes, and the site-wide ones (home page) it must not redefine. */
export function pageNodeIds(p: { pageUrl: string; canonical?: string | null; siteUrl?: string; authorUrl?: string }): PageIds {
  const ids = [
    { id: p.pageUrl, what: "page URL" },
    { id: `${p.pageUrl}${ARTICLE_FRAGMENT}`, what: "article node" },
    { id: `${p.pageUrl}${FAQ_FRAGMENT}`, what: "FAQPage node" },
  ];
  if (p.canonical && p.canonical !== p.pageUrl) ids.push({ id: p.canonical, what: "canonical URL" });
  if (p.siteUrl) ids.push({ id: `${p.siteUrl}/#organization`, what: "publisher node" }, { id: `${p.siteUrl}/#website`, what: "website node" });
  if (p.authorUrl) ids.push({ id: `${p.authorUrl}#person`, what: "author node" });
  return { pageUrl: p.pageUrl, ids };
}

/** Comparable form of an id: resolved against the page, no trailing slash on the path. */
function normId(id: string, base: string): string {
  try {
    const u = new URL(id, base || undefined);
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}${u.search}${u.hash}`;
  } catch {
    return id.trim();
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const typesOf = (v: unknown): string[] | null => (typeof v === "string" && v ? [v] : Array.isArray(v) && v.length > 0 && v.every((t) => typeof t === "string" && t) ? (v as string[]) : null);

class Refused extends Error {}

function walk(value: unknown, page: PageIds | undefined, reserved: Map<string, string>, depth: number): void {
  if (depth > CUSTOM_JSONLD_MAX_DEPTH) throw new Refused(`Custom JSON-LD is nested more than ${CUSTOM_JSONLD_MAX_DEPTH} levels deep.`);
  if (Array.isArray(value)) {
    for (const v of value) walk(v, page, reserved, depth + 1);
    return;
  }
  if (!isObject(value)) return;
  for (const [key, v] of Object.entries(value)) {
    if (key === "@context") throw new Refused('"@context" is allowed only once, at the top.');
    if (key.startsWith("@") && !KEYWORDS.has(key)) throw new Refused(`The keyword "${key}" is not allowed in custom JSON-LD.`);
    if (key === "@id") {
      if (typeof v !== "string" || !v.trim()) throw new Refused('"@id" must be a text value.');
      const what = reserved.get(normId(v, page?.pageUrl ?? ""));
      if (what) throw new Refused(`"@id" ${v} is this page's own ${what}; custom JSON-LD cannot define or override it. Use an id of its own, such as ${page?.pageUrl ?? ""}#howto.`);
    }
    walk(v, page, reserved, depth + 1);
  }
}

/**
 * Check an already-parsed value (the live check and the technical audit parse what the page serves). `page` adds the
 * reserved-id check; without it only shape, types and keywords are checked.
 */
export function checkCustomJsonLdValue(value: unknown, page?: PageIds): { ok: true; nodes: JsonLdNode[]; types: string[] } | { ok: false; error: string } {
  try {
    let list: unknown[];
    if (isObject(value) && "@graph" in value) {
      const extra = Object.keys(value).filter((k) => k !== "@graph" && k !== "@context");
      if (extra.length || !Array.isArray(value["@graph"])) throw new Refused('A "@graph" wrapper may hold only "@context" and the "@graph" list.');
      if ("@context" in value && !(typeof value["@context"] === "string" && SCHEMA_ORG.test(value["@context"]))) throw new Refused('"@context" must be "https://schema.org".');
      list = value["@graph"];
    } else list = Array.isArray(value) ? value : [value];
    if (list.length === 0 || !list.every(isObject)) throw new Refused('Custom JSON-LD must be a JSON object with an "@type" (or a list of such objects).');
    const reserved = new Map((page?.ids ?? []).map((r) => [normId(r.id, page!.pageUrl), r.what] as const));
    const nodes: JsonLdNode[] = [];
    const types: string[] = [];
    for (const raw of list as Record<string, unknown>[]) {
      const { "@context": context, ...node } = raw;
      if (context !== undefined && !(typeof context === "string" && SCHEMA_ORG.test(context))) throw new Refused('"@context" must be "https://schema.org".');
      const t = typesOf(node["@type"]);
      if (!t) throw new Refused('Every node needs an "@type", for example "HowTo".');
      for (const type of t) {
        if (PAGE_OWNED[type]) throw new Refused(`"@type" ${type} is ${PAGE_OWNED[type]}; custom JSON-LD cannot add or override it.`);
        if (!(CUSTOM_JSONLD_TYPES as readonly string[]).includes(type)) throw new Refused(`"@type" ${type} is not allowed in custom JSON-LD. Allowed: ${CUSTOM_JSONLD_TYPES.join(", ")}.`);
      }
      walk(node, page, reserved, 1);
      nodes.push({ "@context": "https://schema.org", ...node } as JsonLdNode);
      types.push(...t);
    }
    return { ok: true, nodes, types: [...new Set(types)] };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.message };
    throw e;
  }
}

/** Check the text an author typed. Empty → no nodes. */
export function parseCustomJsonLd(text: string | null | undefined, page?: PageIds): CustomJsonLd {
  const source = (text ?? "").trim();
  if (!source) return { ok: true, nodes: [], types: [], bytes: 0 };
  const bytes = new TextEncoder().encode(source).length;
  if (bytes > CUSTOM_JSONLD_MAX_BYTES) return { ok: false, error: `Custom JSON-LD is ${(bytes / 1024).toFixed(1)} KB; the limit is ${CUSTOM_JSONLD_MAX_BYTES / 1024} KB.` };
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (e) {
    return { ok: false, error: `Custom JSON-LD is not valid JSON: ${(e as Error).message}` };
  }
  const r = checkCustomJsonLdValue(value, page);
  return r.ok ? { ...r, bytes } : r;
}
