/**
 * Title and meta description templates (Admin → Appearance → SEO & integrations, D-126). Pure and isomorphic: the
 * public pages render with it (lib/seo/metadata.ts), the site-config schema validates with it on save and publish,
 * and the Appearance form previews with it, so all three agree.
 *
 * A template is plain text with variables in braces, the placeholder syntax the footer's copyright line already uses:
 * "{title} {sep} {category} {sep} {site}". An empty template keeps the page's title and description exactly as they
 * were before templates existed. A post's or page's own SEO title and meta description always win over a template.
 */

/** Search results cut titles at roughly 60 characters (about 600px). */
export const TITLE_BUDGET = 60;

/** Field lengths (technical bounds, not editorial limits). */
export const TITLE_TEMPLATE_MAX = 120;
export const DESCRIPTION_TEMPLATE_MAX = 300;

export const TEMPLATE_TYPES = ["blog", "news", "projects", "pages", "category", "tag", "author", "search"] as const;
export type TemplateType = (typeof TEMPLATE_TYPES)[number];
export type TemplateField = "title" | "description";
export type Templates = Record<TemplateType, Record<TemplateField, string>>;

export const TEMPLATE_TYPE_LABELS: Record<TemplateType, string> = {
  blog: "Articles",
  news: "News",
  projects: "Projects",
  pages: "Pages",
  category: "Topic pages",
  tag: "Tag pages",
  author: "Author pages",
  search: "Search page",
};

/** Listings split into pages (/page/2 …): {page} is theirs, and page 2 onwards always gets its own title. */
export const PAGED_TYPES: readonly TemplateType[] = ["category", "tag", "author"];

export const TEMPLATE_VARIABLES = ["title", "site", "sep", "category", "author", "page", "year", "description"] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

export const VARIABLE_HELP: Record<TemplateVariable, string> = {
  title: "the page's own title",
  site: "the site name (General)",
  sep: "the title separator",
  category: "the topic",
  author: "the author's name",
  page: "“Page 2” and so on; empty on the first page",
  year: "the current year",
  description: "the page's own description",
};

const COMMON: TemplateVariable[] = ["title", "site", "sep", "year"];
const EXTRA: Record<TemplateType, TemplateVariable[]> = {
  blog: ["category", "author"],
  news: ["category", "author"],
  projects: ["category", "author"],
  pages: [],
  category: ["category", "page"],
  tag: ["page"],
  author: ["author", "page"],
  search: [],
};

/** The variables a template of this type and field may use; anything else fails validation. */
export function variablesFor(type: TemplateType, field: TemplateField): TemplateVariable[] {
  return [...COMMON, ...EXTRA[type], ...(field === "description" ? (["description"] as const) : [])];
}

export function emptyTemplates(): Templates {
  return Object.fromEntries(TEMPLATE_TYPES.map((t) => [t, { title: "", description: "" }])) as Templates;
}

const VARIABLE = /\{([^{}]*)\}/g;
const list = (vars: readonly string[]) => vars.map((v) => `{${v}}`).join(", ");

/** Problems with a template, in plain words; empty = valid. An empty template is always valid (it means "off"). */
export function validateTemplate(template: string, type: TemplateType, field: TemplateField): string[] {
  if (!template.trim()) return [];
  const allowed = variablesFor(type, field);
  const problems: string[] = [];
  const used = [...template.matchAll(VARIABLE)].map((m) => m[1]!);
  if (/[{}]/.test(template.replace(VARIABLE, ""))) problems.push("Use { and } only around a variable, like {title}.");
  for (const name of new Set(used)) {
    if (allowed.includes(name as TemplateVariable)) continue;
    const known = (TEMPLATE_VARIABLES as readonly string[]).includes(name);
    problems.push(`${known ? `{${name}} is not available for ${TEMPLATE_TYPE_LABELS[type].toLowerCase()}` : `Unknown variable {${name}}`}. Use ${list(allowed)}.`);
  }
  // A title template without the page's own title or name would give many pages the same title.
  if (field === "title" && type !== "search") {
    const own: TemplateVariable[] = type === "category" ? ["title", "category"] : type === "author" ? ["title", "author"] : ["title"];
    if (!own.some((v) => used.includes(v))) problems.push(`Include ${own.map((v) => `{${v}}`).join(" or ")} so every page gets its own title.`);
  }
  return problems;
}

export type TemplateValues = {
  title: string;
  site: string;
  sep: string;
  year: string | number;
  category?: string;
  author?: string;
  /** Listing page number; {page} is "Page N" from 2 on and empty on page 1. */
  page?: number;
  description?: string;
};

function valueOf(name: string, v: TemplateValues): string {
  switch (name) {
    case "page":
      return v.page && v.page > 1 ? `Page ${v.page}` : "";
    case "year":
      return String(v.year);
    case "title":
    case "site":
    case "sep":
    case "category":
    case "author":
    case "description":
      return (v[name] ?? "").trim();
    default:
      return "";
  }
}

/**
 * Separators split a template into parts: {sep}, and in the template's own text |, ·, •, » or › (with any spaces
 * around them), : or , followed by a space, or a dash or slash with a space on each side (so "Next.js-based" is not
 * split).
 */
const SEPARATOR = /\s*\{sep\}\s*|\s*[|·•»›]\s*|[:,]\s+|\s+[-–—/]\s+/g;

type Part = { text: string; vars: number; filled: number };

/**
 * Fill in a template. A part between separators whose variables are all empty (no topic, page 1) is left out together
 * with its words and one separator, so nothing dangles: "{title} {sep} {page} {sep} {site}" on page 1 is
 * "Title | Site". Empty brackets and doubled spaces are tidied away.
 */
export function renderTemplate(template: string, values: TemplateValues): string {
  const parts: Part[] = [];
  const seps: string[] = [];
  let current: Part = { text: "", vars: 0, filled: 0 };
  const addText = (chunk: string) => {
    let last = 0;
    for (const m of chunk.matchAll(VARIABLE)) {
      current.text += chunk.slice(last, m.index);
      const value = valueOf(m[1]!, values);
      current.vars += 1;
      if (value) current.filled += 1;
      current.text += value;
      last = m.index! + m[0].length;
    }
    current.text += chunk.slice(last);
  };
  let last = 0;
  for (const m of template.matchAll(SEPARATOR)) {
    addText(template.slice(last, m.index));
    // {sep} always reads " | "; separators typed in the template keep their own spacing.
    seps.push(m[0].includes("{sep}") ? ` ${values.sep.trim()} ` : m[0]);
    parts.push(current);
    current = { text: "", vars: 0, filled: 0 };
    last = m.index! + m[0].length;
  }
  addText(template.slice(last));
  parts.push(current);

  const tidy = (s: string) => s.replace(/\(\s*\)|\[\s*\]/g, "").replace(/\s+/g, " ").trim();
  let out = "";
  let kept = false;
  for (const [i, p] of parts.entries()) {
    const text = tidy(p.text);
    if (!text || (p.vars > 0 && p.filled === 0)) continue;
    // The separator just before this part: a left-out part takes the separator before it with it (a left-out first
    // part, the one after it).
    if (kept) out += seps[i - 1]!;
    out += text;
    kept = true;
  }
  return out.replace(/\s+/g, " ").trim();
}

const usesVariable = (template: string, name: TemplateVariable) => [...template.matchAll(VARIABLE)].some((m) => m[1] === name);

/** "Title (page 2)": how a listing's page 2 onwards has always been told apart. */
export function pagedTitle(title: string, page?: number): string {
  return page && page > 1 ? `${title} (page ${page})` : title;
}

/**
 * The full title from a template, or null when the template is empty or renders to nothing. Page 2 onwards always
 * differs from page 1: when the template has no {page}, "(page N)" follows the page's own title. Past the 60-character
 * budget {site} is left out, as the site name is without a template.
 */
export function renderTitleTemplate(template: string, values: TemplateValues): string | null {
  if (!template.trim()) return null;
  const v = usesVariable(template, "page") ? values : { ...values, title: pagedTitle(values.title, values.page) };
  const full = renderTemplate(template, v);
  if (full.length > TITLE_BUDGET && usesVariable(template, "site")) {
    const short = renderTemplate(template, { ...v, site: "" });
    if (short) return short;
  }
  return full || null;
}

/** What a page puts in its <title>. `absolute` = the whole title; otherwise the root layout adds " {sep} {site}". */
export type ResolvedTitle = { text: string; absolute: boolean };

/** Without a template: "%s | Site", or the bare title when the site name would push it past the budget. */
export function defaultTitle(title: string, values: Pick<TemplateValues, "site" | "sep">): ResolvedTitle {
  const full = `${title} ${values.sep} ${values.site}`;
  return { text: title, absolute: full.length > TITLE_BUDGET };
}

/**
 * Precedence: the page's own SEO title (as before templates: with the site name when it fits), then the template
 * (the whole title, so the root layout's template is not applied on top and the site name never appears twice), then
 * the page's title as before.
 */
export function resolveTitle(template: string, values: TemplateValues, ownSeoTitle?: string): ResolvedTitle {
  if (ownSeoTitle) return defaultTitle(pagedTitle(ownSeoTitle, values.page), values);
  const rendered = renderTitleTemplate(template, values);
  if (rendered) return { text: rendered, absolute: true };
  return defaultTitle(pagedTitle(values.title, values.page), values);
}

/** The title as a reader sees it in search results (for previews). */
export function displayTitle(r: ResolvedTitle, values: Pick<TemplateValues, "site" | "sep">): string {
  return r.absolute ? r.text : `${r.text} ${values.sep} ${values.site}`;
}

/** The meta description: the page's own SEO description, then the template, then the page's description. */
export function resolveDescription(template: string, values: TemplateValues, ownSeoDescription?: string): string {
  if (ownSeoDescription) return ownSeoDescription;
  const rendered = template.trim() ? renderTemplate(template, values) : "";
  return rendered || (values.description ?? "");
}

/** The current year in the editorial time zone (New Year's Eve in UTC is already next year in Kolkata). */
export function yearIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en", { year: "numeric", timeZone }).format(now);
  } catch {
    return String(now.getUTCFullYear());
  }
}

/** Real content to preview a type's template with in the Appearance editor (built on the server). */
export type TemplateSample = { url: string; title: string; description: string; category?: string; author?: string };
