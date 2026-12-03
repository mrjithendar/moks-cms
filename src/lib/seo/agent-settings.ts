import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { broadcastInvalidate, onInvalidate } from "@/lib/cache-bus";
import { queueCdnPurge } from "@/lib/cdn-purge";
import { log } from "@/lib/log";
import type { Actor } from "@/lib/posts";

/**
 * Settings → Search & SEO → Content for AI agents (D-125): one switch per feature, all off until an admin turns them on
 * (off is exactly the site before D-125):
 * - `markdown`: a Markdown version of every article agents may read, at its URL + `.md` and by `Accept: text/markdown`
 *   on the article URL, linked from llms.txt and from a `rel="alternate"` link in the article's head;
 * - `llmsFull`: `/llms-full.txt`, the full text of those articles; `llmsFullMaxBytes` caps one page of it (empty = no
 *   cap, the whole text in one file; the owner sets the number);
 * - `contentSignals`: Content-Signal lines in robots.txt from the AI crawler policy (lib/seo/content-signals.ts).
 *
 * One `setting` row, `agent_content`. The proxy (src/proxy.ts) reads it for article addresses, so this module stays free
 * of server-only imports and keeps its copy on globalThis (the proxy and the app are separate bundles in one process). A
 * save applies on every replica at once (cache-bus "integrations", which also clears the page cache: article heads and
 * llms.txt change) and queues a Cloudflare purge of what changed.
 */
const KEY = "agent_content";

export type AgentContentSettings = { markdown: boolean; llmsFull: boolean; llmsFullMaxBytes: number | null; contentSignals: boolean };

export const AGENT_CONTENT_DEFAULTS: AgentContentSettings = { markdown: false, llmsFull: false, llmsFullMaxBytes: null, contentSignals: false };

/**
 * The smallest page size accepted: room for the file's header and one article's title block. A technical floor, not a
 * cap: the cap itself starts empty and is the owner's to set.
 */
export const LLMS_FULL_MIN_BYTES = 1024;

/** A stored value as settings; anything unusable falls back to the default (off / no cap). */
export function parseAgentContent(value: unknown): AgentContentSettings {
  const v = (value ?? {}) as Partial<Record<keyof AgentContentSettings, unknown>>;
  const cap = typeof v.llmsFullMaxBytes === "number" && Number.isSafeInteger(v.llmsFullMaxBytes) && v.llmsFullMaxBytes >= LLMS_FULL_MIN_BYTES ? v.llmsFullMaxBytes : null;
  return { markdown: v.markdown === true, llmsFull: v.llmsFull === true, llmsFullMaxBytes: cap, contentSignals: v.contentSignals === true };
}

type State = { cached: Promise<AgentContentSettings> | null; failedUntil: number };
const g = globalThis as unknown as { __agentContent?: State };
const state = (): State => (g.__agentContent ??= { cached: null, failedUntil: 0 });

/**
 * After a failed read, the effective settings stay "all off" this long before the database is asked again (technical
 * constant, as the redirect table's copy): the proxy asks on every article request and must not retry per request.
 */
const RETRY_AFTER_FAILURE_MS = 30_000;

onInvalidate("integrations", () => {
  state().cached = null;
  state().failedUntil = 0;
});

async function readStored(): Promise<AgentContentSettings> {
  const s = state();
  s.cached ??= (async () => {
    const db = await getDb();
    const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, KEY));
    return parseAgentContent(row?.value);
  })().catch((err) => {
    s.cached = null;
    throw err;
  });
  return s.cached;
}

/** What is saved (the form shows it). Throws when the database cannot be read. */
export async function agentContentSettings(): Promise<AgentContentSettings> {
  return readStored();
}

/** The settings in effect. Never throws: with the database unavailable everything is off, as before D-125. */
export async function effectiveAgentContent(): Promise<AgentContentSettings> {
  const s = state();
  if (!s.cached && Date.now() < s.failedUntil) return AGENT_CONTENT_DEFAULTS;
  return readStored().catch((err) => {
    s.failedUntil = Date.now() + RETRY_AFTER_FAILURE_MS;
    log.warn("content for AI agents settings unreadable; all off", { event: "agent_content_settings_unreadable", err });
    return AGENT_CONTENT_DEFAULTS;
  });
}

export type AgentContentInput = { markdown: boolean; llmsFull: boolean; llmsFullMaxBytes: string; contentSignals: boolean };

/** Save (admins only). The page size is empty (no cap) or a whole number of bytes, at least LLMS_FULL_MIN_BYTES. */
export async function saveAgentContentSettings(actor: Actor, input: AgentContentInput): Promise<AgentContentSettings> {
  const { PostError } = await import("@/lib/posts");
  if (actor.role !== "admin") throw new PostError("Only admins can change these settings.", 403);
  const raw = input.llmsFullMaxBytes.trim().replace(/[\s,_]/g, "");
  let cap: number | null = null;
  if (raw) {
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < LLMS_FULL_MIN_BYTES) {
      throw new PostError("Some values are not valid.", 400, [`llms-full.txt page size: a whole number of bytes, at least ${LLMS_FULL_MIN_BYTES}, or empty for no cap.`]);
    }
    cap = n;
  }
  const next: AgentContentSettings = { markdown: input.markdown, llmsFull: input.llmsFull, llmsFullMaxBytes: cap, contentSignals: input.contentSignals };
  const before = await readStored();
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: KEY, value: next, updatedBy: actor.id })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: next, updatedBy: actor.id, updatedAt: new Date() } });
  broadcastInvalidate("integrations");

  // Cloudflare: the Markdown switch changes every article's head (rel="alternate") and llms.txt, so everything; the
  // others only their own files.
  if (before.markdown !== next.markdown) queueCdnPurge({ everything: true });
  const paths: string[] = [];
  if (before.contentSignals !== next.contentSignals) paths.push("/robots.txt");
  if (before.llmsFull !== next.llmsFull || before.llmsFullMaxBytes !== next.llmsFullMaxBytes) paths.push("/llms-full.txt", "/llms.txt");
  if (paths.length) queueCdnPurge({ paths });

  const { audit } = await import("@/lib/audit");
  await audit(actor, "seo.agent_content", "/llms.txt", { before, after: next }, { severity: "notice" });
  return next;
}
