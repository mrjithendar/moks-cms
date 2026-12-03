import { getTableColumns, type Table } from "drizzle-orm";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { collections } from "@/config/taxonomy";
import * as schema from "@/db/schema";

/**
 * The portable content export (D-138, docs/CONTENT_EXPORT.md): one Markdown file per post and page with every field in
 * its front matter (or a JSON file per post and page), categories, tags, authors, redirects and a media manifest, in one
 * zip with a versioned manifest. Pure: no database, no storage (lib/content-export/export.ts reads, import.ts writes).
 *
 * Which fields a file holds is derived from the tables (getTableColumns), so a column added to `post` or `page` later is
 * exported without touching this file. A column is left out only when it is listed below with the reason, or when its
 * name says it holds a secret (SECRET_COLUMN: a password-protected post's hash, a token) or names a person of this site
 * (PERSON_COLUMN: `redirect.createdBy` holds an admin's email address), which are never exported.
 * tests/content-export.test.ts fails when a column is neither exported nor listed.
 */

export const CONTENT_EXPORT_FORMAT = "moks-cms-content-export";
/** Raised when a change means an older importer would misread a file; an importer refuses versions newer than its own. */
export const CONTENT_EXPORT_VERSION = 1;

export const EXPORT_STATUSES = ["draft", "review", "scheduled", "published", "archived"] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];
/** What can be exported: the post collections and the site's pages. */
export const EXPORT_SCOPES = [...collections, "pages"] as const;
export type ExportScope = (typeof EXPORT_SCOPES)[number];
export const EXPORT_VARIANTS = ["markdown", "json"] as const;
export type ExportVariant = (typeof EXPORT_VARIANTS)[number];

/** A column whose name says it holds a secret is never exported, whatever table it is in. */
export const SECRET_COLUMN = /pass(word|phrase)|hash|secret|token|salt|otp|email/i;
/**
 * A column that names a person of this site (an account id, or who did something: `createdBy` holds an admin's
 * sign-in, an email address) is never exported either: bylines go out as public author slugs instead.
 */
export const PERSON_COLUMN = /(By|ById|UserId)$|^(userId|actorId|actor)$/;
/** Never in an export, whatever table: secrets and people (lib/privacy/inventory.ts lists who is where). */
export const neverExported = (key: string) => SECRET_COLUMN.test(key) || PERSON_COLUMN.test(key);

/** Post columns that are not front matter fields, and why. Every other column of `post` is exported. */
export const POST_EXCLUDED: Record<string, string> = {
  body: "the Markdown after the front matter (`body` in the JSON variant)",
  authorId: "a user id means nothing on another site: `author` holds the author's public slug instead",
  deletedAt: "posts in the trash are never exported",
};

/** Page columns that are not front matter fields, and why. Every other column of `page` is exported. */
export const PAGE_EXCLUDED: Record<string, string> = {
  body: "the Markdown after the front matter (`body` in the JSON variant)",
  deletedAt: "pages in the trash are never exported",
};

/** Author profile columns left out: the account behind a byline stays on this site (no user id, email or password). */
export const AUTHOR_EXCLUDED: Record<string, string> = {
  userId: "the account behind the byline is never exported",
};

/** The media manifest's fields (an allowlist: storage keys, the uploader and the legacy key are this site's own). */
export const MEDIA_FIELDS = ["id", "filename", "contentType", "kind", "visibility", "sizeBytes", "width", "height", "alt", "title", "caption", "description", "tags", "createdAt"] as const;

/** The columns of a table that are exported: all of them, less the listed ones and any that holds a secret. */
export function exportedColumns(table: Table, excluded: Record<string, string> = {}): string[] {
  return Object.keys(getTableColumns(table)).filter((k) => !(k in excluded) && !neverExported(k));
}

/** A database value as it is written to a file: instants as ISO 8601 (UTC), everything else as it is. */
export function plain(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value === undefined) return null;
  return value;
}

/** The columns of a table left out of its files, with the reason (the listed ones and those never exported). */
export function excludedColumns(table: Table, excluded: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(getTableColumns(table))) {
    if (k in excluded) out[k] = excluded[k]!;
    else if (SECRET_COLUMN.test(k)) out[k] = "may hold a secret: never exported";
    else if (PERSON_COLUMN.test(k)) out[k] = "names a person of this site: never exported";
  }
  return out;
}

/**
 * The exported fields of a row, in the table's column order. `replace` puts another field where an excluded column was
 * (a post's `author` slug where `authorId` is).
 */
export function fieldsOf(table: Table, row: Record<string, unknown>, excluded: Record<string, string>, replace: Record<string, [string, unknown]> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(getTableColumns(table))) {
    if (replace[key]) out[replace[key][0]] = replace[key][1];
    else if (!(key in excluded) && !neverExported(key)) out[key] = plain(row[key]);
  }
  return out;
}

export const postFields = (row: Record<string, unknown>, authorSlug: string | null) => fieldsOf(schema.post, row, POST_EXCLUDED, { authorId: ["author", authorSlug] });
export const pageFields = (row: Record<string, unknown>) => fieldsOf(schema.page, row, PAGE_EXCLUDED);

// --- Markdown files ---------------------------------------------------------------------------------------------

/** `---`, the fields as YAML, `---`, then the body exactly as stored (it is read back byte for byte). */
export function toMarkdownFile(fields: Record<string, unknown>, body: string): string {
  return `---\n${stringify(fields, { lineWidth: 0 })}---\n${body}`;
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Front matter (YAML 1.2 core schema: dates stay strings) and body of an exported Markdown file. */
export function parseMarkdownFile(text: string): { fields: Record<string, unknown>; body: string } {
  const source = text.replace(/^﻿/, "");
  const m = FRONT_MATTER.exec(source);
  if (!m) throw new Error("no front matter (the file must start with a --- block)");
  const data = parse(m[1] ?? "", { schema: "core" }) as unknown;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("the front matter is not a set of fields");
  return { fields: data as Record<string, unknown>, body: source.slice(m[0].length) };
}

/** A JSON-variant file: the fields and `body` in one object. */
export function toJsonFile(fields: Record<string, unknown>, body: string): string {
  return `${JSON.stringify({ ...fields, body }, null, 2)}\n`;
}

export function parseJsonFile(text: string): { fields: Record<string, unknown>; body: string } {
  const data = JSON.parse(text.replace(/^﻿/, "")) as unknown;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("the file is not a JSON object");
  const { body, ...fields } = data as Record<string, unknown>;
  if (body !== undefined && typeof body !== "string") throw new Error("body must be text");
  return { fields, body: (body as string | undefined) ?? "" };
}

// --- Paths --------------------------------------------------------------------------------------------------------

const extension = (variant: ExportVariant) => (variant === "json" ? "json" : "md");
export const postPath = (variant: ExportVariant, collection: string, slug: string) => `posts/${collection}/${slug}.${extension(variant)}`;
export const pagePath = (variant: ExportVariant, slug: string) => `pages/${slug}.${extension(variant)}`;
export const mediaFilePath = (id: string, filename: string) => `media/files/${id}/${filename.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 120) || "file"}`;
const POST_FILE = /^posts\/(blog|news|projects)\/([^/]+)\.(md|json)$/;
const PAGE_FILE = /^pages\/([^/]+)\.(md|json)$/;

/** What an archive path is, relative to the export's folder. */
export function classifyPath(rel: string): { kind: "post"; collection: string; slug: string; ext: "md" | "json" } | { kind: "page"; slug: string; ext: "md" | "json" } | { kind: "other" } {
  const p = POST_FILE.exec(rel);
  if (p) return { kind: "post", collection: p[1]!, slug: p[2]!, ext: p[3] as "md" | "json" };
  const g = PAGE_FILE.exec(rel);
  if (g) return { kind: "page", slug: g[1]!, ext: g[2] as "md" | "json" };
  return { kind: "other" };
}

/** `<host>-content-<yyyymmdd>-<hhmm>.zip` (UTC), also the archive's top folder without `.zip`. */
export function exportName(host: string, at: Date): string {
  const safeHost = host.replace(/[^a-z0-9.-]/gi, "-").toLowerCase() || "site";
  const d = at.toISOString();
  return `${safeHost}-content-${d.slice(0, 10).replace(/-/g, "")}-${d.slice(11, 16).replace(":", "")}.zip`;
}

// --- Options ------------------------------------------------------------------------------------------------------

const day = z.union([z.literal(""), z.null(), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date as YYYY-MM-DD")]).transform((v) => v || null);

export const exportOptions = z
  .object({
    scopes: z.array(z.enum(EXPORT_SCOPES)).min(1, "Choose at least one collection or Pages.").default([...EXPORT_SCOPES]),
    statuses: z.array(z.enum(EXPORT_STATUSES)).min(1, "Choose at least one status.").default([...EXPORT_STATUSES]),
    from: day.default(null),
    to: day.default(null),
    variant: z.enum(EXPORT_VARIANTS).default("markdown"),
    includeMedia: z.boolean().default(false),
  })
  .refine((o) => !o.from || !o.to || o.from <= o.to, { message: "The start date must be on or before the end date.", path: ["to"] });
export type ExportOptions = z.output<typeof exportOptions>;

/** Editorial time (Asia/Kolkata, AGENTS.md): a day starts and ends there; compared in UTC. */
const EDITORIAL_OFFSET = "+05:30";
export function dateRange(o: Pick<ExportOptions, "from" | "to">): { from: Date | null; to: Date | null } {
  return {
    from: o.from ? new Date(`${o.from}T00:00:00${EDITORIAL_OFFSET}`) : null,
    to: o.to ? new Date(`${o.to}T23:59:59.999${EDITORIAL_OFFSET}`) : null,
  };
}

/** Options from a query string (the direct download) or a form: lists are comma-separated or repeated. */
export function optionsFromParams(get: (name: string) => string[]): ExportOptions {
  const list = (name: string) => get(name).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
  const raw: Record<string, unknown> = {
    scopes: list("scopes"),
    statuses: list("statuses"),
    from: get("from")[0] ?? null,
    to: get("to")[0] ?? null,
    variant: get("variant")[0] || undefined,
    includeMedia: ["1", "true", "on"].includes(get("includeMedia")[0] ?? ""),
  };
  if (!(raw.scopes as string[]).length) delete raw.scopes;
  if (!(raw.statuses as string[]).length) delete raw.statuses;
  const parsed = exportOptions.safeParse(raw);
  if (!parsed.success) throw new ExportOptionsError(parsed.error.issues.map((i) => i.message));
  return parsed.data;
}

export class ExportOptionsError extends Error {
  constructor(readonly issues: string[]) {
    super(issues.join(" "));
  }
}

// --- Manifest -----------------------------------------------------------------------------------------------------

export type ExportCounts = { posts: number; pages: number; categories: number; tags: number; authors: number; redirects: number; media: number; mediaFiles: number };

export type ExportManifest = {
  format: typeof CONTENT_EXPORT_FORMAT;
  version: number;
  variant: ExportVariant;
  generator: string;
  generatedAt: string;
  site: { url: string; host: string };
  filters: { scopes: ExportScope[]; statuses: ExportStatus[]; from: string | null; to: string | null };
  includesMediaFiles: boolean;
  counts: ExportCounts;
  /** The front matter fields of a post and of a page, in file order. */
  fields: { post: string[]; page: string[] };
  /** Columns not in the files, and why. */
  excluded: { post: Record<string, string>; page: Record<string, string> };
};

export const manifestSchema = z.looseObject({
  format: z.literal(CONTENT_EXPORT_FORMAT, { error: `not a content export (manifest.json must say "format": "${CONTENT_EXPORT_FORMAT}")` }),
  version: z.number().int().min(1),
  variant: z.enum(EXPORT_VARIANTS),
  generatedAt: z.string().optional(),
  site: z.looseObject({ url: z.string().optional(), host: z.string().optional() }).optional(),
});

/** categories.json: what a missing category is created from. */
export const categoryFileSchema = z.array(
  z.looseObject({ slug: z.string(), label: z.string(), intro: z.string(), icon: z.string().optional(), tone: z.string().optional(), sort: z.number().optional() }),
);

/** authors.json: bylines, matched to this site's authors by slug (nobody is created). */
export const authorFileSchema = z.array(z.looseObject({ slug: z.string(), displayName: z.string().optional() }));

const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The part of a post file the importer relies on; the rest is checked by the post service's own schema (lib/posts.ts). */
export const importPostSchema = z.looseObject({
  collection: z.enum(collections),
  slug: z.string().regex(kebab, "must be kebab-case").max(200),
  title: z.string(),
  author: z.string().nullish(),
});

export const importPageSchema = z.looseObject({
  slug: z.string().regex(kebab, "must be kebab-case").max(200),
  title: z.string().trim().min(1, "a page needs a title").max(300),
  description: z.string().max(2000).default(""),
  seoTitle: z.string().nullish(),
  seoDescription: z.string().nullish(),
  featuredImage: z.looseObject({ src: z.string(), alt: z.string(), width: z.number(), height: z.number() }).nullish(),
  noindex: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(10_000).default(100),
});

/** The README at the top of every export. */
export function exportReadme(m: ExportManifest): string {
  return [
    `Content export of ${m.site.url}, made ${m.generatedAt}.`,
    "",
    `Format ${m.format}, version ${m.version} (${m.variant === "json" ? "JSON variant" : "Markdown variant"}). Described in docs/CONTENT_EXPORT.md of moks-cms.`,
    "",
    "manifest.json       what this export holds: filters, counts, the front matter fields",
    `posts/<collection>/<slug>.${m.variant === "json" ? "json" : "md"}   one file per post`,
    `pages/<slug>.${m.variant === "json" ? "json" : "md"}               one file per page`,
    "categories.json     every category (slug, label, intro, icon, tone, order)",
    "tags.json           the tags of the exported posts, with how many use each",
    "authors.json        the bylines of the exported posts (public profile only)",
    "redirects.json      every redirect of the site",
    "media/manifest.json the media the exported posts and pages use, with their URLs",
    m.includesMediaFiles ? "media/files/<id>/   the media files themselves" : "                    (media files are not included: download them from their URLs)",
    "",
    "Never included: email addresses, passwords or their hashes, sessions, API keys, tokens or other secrets.",
    "Admin → Tools → Export & import on a moks-cms site imports this file as drafts.",
    "",
  ].join("\n");
}
