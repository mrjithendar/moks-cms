import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { correctedStatus } from "./calendar-status";

/**
 * KAN-170 (D-398): a read-only inventory of the editorial records, and a dry-run plan for what it finds.
 *
 * Reconciliation used to be scattered and to run on reads (the Calendar page's GET rewrote rows, G-PERF-1). Since this
 * ticket the worker tick reconciles (scheduler.ts calendarReconcileTick) and reading never writes. This module answers a
 * different question: which records disagree with each other right now, across calendar items, posts, drafts, flow
 * runs, topics and (when given) the site repository's article files. It never changes anything:
 * - `readSnapshot` reads compact rows page by page (keyset on id, `pageSize` rows a query) through a `ReadQuery` that the
 *   caller runs inside a READ ONLY transaction (scripts/editorial-inventory.ts, the MCP tool and the metrics do);
 * - `classify` is pure: a snapshot in, findings out (tests/editorial-inventory.test.ts);
 * - `planFixes` is a dry run: what each category would need, and who does it (the reconcile tick on its own, or the
 *   owner). Nothing in this file or its callers applies a plan: a bulk change needs the owner's explicit approval
 *   (enterprise hardening spec, section 9) and is a separate, reviewed change.
 */

export type ReadQuery = <T>(text: string) => Promise<T[]>;

export type ItemRow = {
  id: string;
  title: string;
  status: string;
  pipeline_state: string;
  post_id: string | null;
  target_date: string | null;
  pipeline_at: string | null;
  trashed: boolean;
  source: string | null;
  git_collection: string | null;
  git_slug: string | null;
};
export type PostRow = { id: string; collection: string; slug: string; title: string; status: string; deleted: boolean };
export type DraftRow = { id: string; kind: string; status: string; article_id: string | null; calendar_id: string | null; owned_by_run: boolean; updated_at: string; has_active_run: boolean };
export type RunRow = { run_id: string; flow_name: string; status: string; draft_id: string | null; started_at: string; updated_at: string };
export type TopicRow = { id: string; status: string; calendar_id: string };
export type GitFile = { collection: string; slug: string };

export type Snapshot = {
  /** The database's clock when the snapshot was read (ISO). */
  now: string;
  items: ItemRow[];
  posts: PostRow[];
  drafts: DraftRow[];
  runs: RunRow[];
  topics: TopicRow[];
  /** The site repository's article files (content/<collection>/<slug>.mdx); null when no folder was given. */
  gitFiles: GitFile[] | null;
  /** A table had more rows than `maxRows`: the inventory covers the first ones only. */
  truncated: string[];
};

/** Who resolves a category: the worker's reconcile tick on its own, the owner after reading the report, or nobody. */
export type Resolution = "automatic" | "owner" | "info";

export const ARTICLE_COLLECTIONS = ["blog", "news", "projects"] as const;
/** Draft statuses that still wait for something (the same list as calendar-leftovers.ts OPEN_DRAFTS). */
export const OPEN_DRAFT_STATUSES = ["generating", "ready_for_review", "generation_failed", "scheduled", "publishing"] as const;
export const ACTIVE_RUN_STATUSES = ["queued", "running", "retrying"] as const;
const FAILED_STATES = ["research_failed", "generation_failed", "image_generation_failed", "validation_failed", "publish_failed"];

export const CATEGORIES = {
  item_post_deleted: {
    label: "Calendar items linked to a post that was deleted or is in the trash",
    resolution: "automatic",
    plan: "The reconcile tick clears the link within a minute (the item then offers Generate draft again). Nothing for the owner unless it persists.",
  },
  published_item_post_gone: {
    label: "Published calendar items whose post is missing or in the trash",
    resolution: "owner",
    plan: "Owner decides per item: restore the post from the trash (the item stays published), or delete the calendar item. No automatic change: the item's history must not be rewritten.",
  },
  published_item_post_unpublished: {
    label: "Published calendar items whose post is not published",
    resolution: "owner",
    plan: "Owner checks the post: publish it again, or move the item back. Unpublishing is a person's act, so nothing is changed automatically.",
  },
  item_behind_published_post: {
    label: "Calendar items not marked published although their post is live",
    resolution: "automatic",
    plan: "The reconcile tick marks the item published and closes its stale review drafts as superseded.",
  },
  in_progress_without_post: {
    label: "Items shown as drafting or in review with no post",
    resolution: "automatic",
    plan: "The reconcile tick moves the status back to approved (planned, no draft).",
  },
  status_mismatch: {
    label: "Items whose status contradicts their pipeline state (D-188)",
    resolution: "automatic",
    plan: "The reconcile tick sets the status the pipeline state implies (calendar-status.ts STATUS_RULES).",
  },
  post_in_several_items: {
    label: "Posts linked from more than one calendar item",
    resolution: "owner",
    plan: "Owner keeps one item per post and deletes the others (Calendar → item → Delete keeps the post).",
  },
  post_without_item: {
    label: "Articles (blog, news, projects) with no calendar item",
    resolution: "info",
    plan: "Expected for articles written before the calendar. A Git article gets its item on its next content push (recordPublishedGitItem). No action unless the owner wants them in the calendar.",
  },
  scheduled_overdue: {
    label: "Scheduled items more than a day past their date and not published",
    resolution: "owner",
    plan: "Owner reads the item's last publish error and reschedules or unschedules it. Nothing is republished automatically.",
  },
  failed_item_idle: {
    label: "Items left in a failed state for longer than the idle limit",
    resolution: "owner",
    plan: "Owner retries (Regenerate / Retry) or deletes each item.",
  },
  draft_post_missing: {
    label: "Open drafts whose article is missing or in the trash",
    resolution: "owner",
    plan: "Owner rejects the draft in the review queue (the queue already hides them). No automatic change.",
  },
  draft_item_missing: {
    label: "Open drafts whose calendar item is missing or deleted",
    resolution: "owner",
    plan: "Owner rejects the draft, or restores the item from the trash.",
  },
  draft_generating_without_run: {
    label: "Drafts still 'generating' with no queued or running flow run",
    resolution: "automatic",
    plan: "The SEO agent's draft sweep marks them generation_failed (stuck-drafts.ts). If they persist, the sweep is not running: check the SEO agent.",
  },
  stale_active_run: {
    label: "Flow runs queued or running and untouched for longer than the stale limit (no pod appears to hold them)",
    resolution: "owner",
    plan: "The SEO agent's orphan sweep fails these; if they persist, check the agent and the run's pod, then fail or rerun the run from the run's page. No run is cancelled by this report.",
  },
  topic_item_missing: {
    label: "Topics pointing to a calendar item that no longer exists",
    resolution: "owner",
    plan: "Owner clears the topic's link (a reviewed one-off fix); the topic is otherwise unaffected.",
  },
  git_item_without_post: {
    label: "Git calendar items with no live post",
    resolution: "owner",
    plan: "Owner checks the file in the site repository: push it again (the item links to the new post) or delete the item.",
  },
  git_slug_mismatch: {
    label: "Git calendar items whose post was renamed (collection or slug differs from the file recorded on the item)",
    resolution: "owner",
    plan: "Owner confirms the new path is right; the next push of the renamed file records the item against it. Keep a redirect from the old URL.",
  },
  git_file_not_linked: {
    label: "Article files in the site repository without a live post or a Git calendar item",
    resolution: "owner",
    plan: "Owner runs the site's content push (dry run first, scripts/push-content.py); it creates or records the missing ones.",
  },
  git_item_without_file: {
    label: "Git calendar items whose file is not in the site repository any more",
    resolution: "owner",
    plan: "Owner checks whether the file was renamed or removed; delete the item or push the file again.",
  },
} as const satisfies Record<string, { label: string; resolution: Resolution; plan: string }>;

export type Category = keyof typeof CATEGORIES;
export const CATEGORY_KEYS = Object.keys(CATEGORIES) as Category[];

export type Finding = { category: Category; id: string; title?: string; detail: string };

export type ClassifyOptions = {
  /** An active run untouched this long is stale (default 60 minutes). */
  staleRunMinutes?: number;
  /** A generating draft with no active run, untouched this long, is stuck (default 60 minutes). */
  stuckDraftMinutes?: number;
  /** An item in a failed state for this long is idle (default 7 days). */
  failedIdleDays?: number;
};

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ms = (iso: string | null) => (iso ? Date.parse(iso) : NaN);
const path = (collection: string | null, slug: string | null) => `${collection ?? "?"}/${slug ?? "?"}`;

/** Every disagreement between the records in `s` (pure: the same snapshot gives the same findings, in a stable order). */
export function classify(s: Snapshot, opts: ClassifyOptions = {}): Finding[] {
  const now = Date.parse(s.now);
  const staleRunMs = (opts.staleRunMinutes ?? 60) * MIN;
  const stuckDraftMs = (opts.stuckDraftMinutes ?? 60) * MIN;
  const failedIdleMs = (opts.failedIdleDays ?? 7) * DAY;
  const posts = new Map(s.posts.map((p) => [p.id, p]));
  const items = new Map(s.items.map((i) => [i.id, i]));
  const live = s.items.filter((i) => i.status !== "dropped" && !i.trashed);
  const out: Finding[] = [];
  const add = (category: Category, id: string, detail: string, title?: string) => out.push({ category, id, detail, ...(title !== undefined ? { title } : {}) });

  for (const i of live) {
    const p = i.post_id ? posts.get(i.post_id) : undefined;
    const postGone = i.post_id !== null && (!p || p.deleted);
    if (i.status === "published") {
      if (postGone) add("published_item_post_gone", i.id, `post ${i.post_id} ${p ? "is in the trash" : "does not exist"}`, i.title);
      else if (p && p.status !== "published") add("published_item_post_unpublished", i.id, `post ${p.id} is ${p.status}`, i.title);
    } else if (postGone) {
      add("item_post_deleted", i.id, `post ${i.post_id} ${p ? "is in the trash" : "does not exist"}`, i.title);
    } else if (p && p.status === "published") {
      add("item_behind_published_post", i.id, `item is ${i.status}, post ${p.id} is published`, i.title);
    }
    if (i.post_id === null && (i.status === "drafting" || i.status === "in_review")) add("in_progress_without_post", i.id, `status ${i.status} with no post`, i.title);
    const corrected = correctedStatus(i.pipeline_state, i.status, i.post_id !== null && !postGone);
    if (corrected) add("status_mismatch", i.id, `status ${i.status}, pipeline state ${i.pipeline_state}: should be ${corrected}`, i.title);
    if (i.pipeline_state === "scheduled" && i.status !== "published" && i.target_date && Date.parse(`${i.target_date}T00:00:00Z`) + 2 * DAY < now)
      add("scheduled_overdue", i.id, `planned for ${i.target_date}`, i.title);
    if (FAILED_STATES.includes(i.pipeline_state) && now - ms(i.pipeline_at) > failedIdleMs)
      add("failed_item_idle", i.id, `${i.pipeline_state} since ${i.pipeline_at}`, i.title);
    if (i.source === "git") {
      if (!p || p.deleted) add("git_item_without_post", i.id, `file ${path(i.git_collection, i.git_slug)}: ${i.post_id ? "post gone" : "no post linked"}`, i.title);
      else if (i.git_slug && (p.slug !== i.git_slug || (i.git_collection && p.collection !== i.git_collection)))
        add("git_slug_mismatch", i.id, `item records ${path(i.git_collection, i.git_slug)}, post is ${path(p.collection, p.slug)}`, i.title);
    }
  }

  const byPost = new Map<string, string[]>();
  for (const i of live) if (i.post_id) byPost.set(i.post_id, [...(byPost.get(i.post_id) ?? []), i.id]);
  for (const [postId, ids] of byPost) if (ids.length > 1) add("post_in_several_items", postId, `items ${ids.sort().join(", ")}`, posts.get(postId)?.title);

  const linked = new Set(s.items.filter((i) => i.status !== "dropped" && i.post_id).map((i) => i.post_id!));
  for (const p of s.posts) {
    if (p.deleted || !(ARTICLE_COLLECTIONS as readonly string[]).includes(p.collection)) continue;
    if (!linked.has(p.id)) add("post_without_item", p.id, `${path(p.collection, p.slug)} (${p.status})`, p.title);
  }

  for (const d of s.drafts) {
    if (d.article_id) {
      const p = posts.get(d.article_id);
      if (!p || p.deleted) add("draft_post_missing", d.id, `${d.kind} draft (${d.status}) for post ${d.article_id}, ${p ? "in the trash" : "missing"}`);
    }
    if (d.calendar_id) {
      const it = items.get(d.calendar_id);
      if (!it || it.status === "dropped") add("draft_item_missing", d.id, `${d.kind} draft (${d.status}) for item ${d.calendar_id}, ${it ? (it.trashed ? "in the trash" : "deleted") : "missing"}`);
    }
    if (d.status === "generating" && d.owned_by_run && !d.has_active_run && now - ms(d.updated_at) > stuckDraftMs)
      add("draft_generating_without_run", d.id, `${d.kind} draft untouched since ${d.updated_at}`);
  }

  for (const r of s.runs) if (now - ms(r.updated_at) > staleRunMs) add("stale_active_run", r.run_id, `${r.flow_name} ${r.status} since ${r.started_at}, last update ${r.updated_at}`);

  for (const t of s.topics) if (!items.has(t.calendar_id)) add("topic_item_missing", t.id, `topic (${t.status}) links item ${t.calendar_id}`);

  if (s.gitFiles) {
    const files = new Set(s.gitFiles.map((f) => path(f.collection, f.slug)));
    const livePosts = new Map(s.posts.filter((p) => !p.deleted).map((p) => [path(p.collection, p.slug), p]));
    const gitItemPosts = new Set(live.filter((i) => i.source === "git" && i.post_id).map((i) => i.post_id!));
    for (const f of [...s.gitFiles].sort((a, b) => path(a.collection, a.slug).localeCompare(path(b.collection, b.slug)))) {
      const key = path(f.collection, f.slug);
      const p = livePosts.get(key);
      if (!p) add("git_file_not_linked", key, "no live post at this path");
      else if (!gitItemPosts.has(p.id)) add("git_file_not_linked", key, `post ${p.id} has no Git calendar item`, p.title);
    }
    for (const i of live) if (i.source === "git" && i.git_slug && !files.has(path(i.git_collection, i.git_slug))) add("git_item_without_file", i.id, `file ${path(i.git_collection, i.git_slug)} not in the repository`, i.title);
  }

  return out.sort((a, b) => CATEGORY_KEYS.indexOf(a.category) - CATEGORY_KEYS.indexOf(b.category) || a.id.localeCompare(b.id));
}

export type FixStep = { category: Category; count: number; ids: string[]; resolution: Resolution; action: string };

/** The dry-run plan: one step per category found, with who resolves it. Nothing is applied here or by any caller. */
export function planFixes(findings: Finding[], idsPerStep = 50): FixStep[] {
  return CATEGORY_KEYS.flatMap((category) => {
    const ids = findings.filter((f) => f.category === category).map((f) => f.id);
    if (!ids.length) return [];
    const c = CATEGORIES[category];
    return [{ category, count: ids.length, ids: ids.slice(0, idsPerStep), resolution: c.resolution, action: c.plan }];
  });
}

export type InventoryReport = {
  generatedAt: string;
  readOnly: true;
  dryRun: true;
  totals: { items: number; posts: number; openDrafts: number; activeRuns: number; linkedTopics: number; gitFiles: number | null };
  truncated: string[];
  counts: Record<Category, number>;
  findings: Finding[];
  plan: FixStep[];
};

export function buildReport(s: Snapshot, opts: ClassifyOptions = {}): InventoryReport {
  const findings = classify(s, opts);
  const counts = Object.fromEntries(CATEGORY_KEYS.map((k) => [k, findings.filter((f) => f.category === k).length])) as Record<Category, number>;
  return {
    generatedAt: s.now,
    readOnly: true,
    dryRun: true,
    totals: { items: s.items.length, posts: s.posts.length, openDrafts: s.drafts.length, activeRuns: s.runs.length, linkedTopics: s.topics.length, gitFiles: s.gitFiles ? s.gitFiles.length : null },
    truncated: s.truncated,
    counts,
    findings,
    plan: planFixes(findings),
  };
}

/** The report as Markdown, for the owner (report.md beside report.json). */
export function renderInventoryMarkdown(r: InventoryReport, maxRows = 25): string {
  const lines = [
    "# Editorial inventory (read only, dry run)",
    "",
    `Generated ${r.generatedAt}. Nothing was changed: the database was read in a READ ONLY transaction and the plan below is not applied.`,
    "",
    `Read: ${r.totals.items} calendar items, ${r.totals.posts} posts, ${r.totals.openDrafts} open drafts, ${r.totals.activeRuns} active flow runs, ${r.totals.linkedTopics} topics linked to an item${r.totals.gitFiles === null ? " (no site repository given: the Git file checks did not run)" : `, ${r.totals.gitFiles} article files`}.`,
  ];
  if (r.truncated.length) lines.push("", `**Truncated:** ${r.truncated.join(", ")} had more rows than the limit; raise --max-rows.`);
  lines.push("", "| Category | Count | Resolved by |", "|---|---:|---|");
  for (const k of CATEGORY_KEYS) lines.push(`| ${CATEGORIES[k].label} (\`${k}\`) | ${r.counts[k]} | ${CATEGORIES[k].resolution} |`);
  lines.push("", "## Dry-run plan", "");
  if (!r.plan.length) lines.push("Nothing to fix.");
  for (const step of r.plan) {
    lines.push(`### ${CATEGORIES[step.category].label} (${step.count})`, "", `${step.action}`, "");
    const rows = r.findings.filter((f) => f.category === step.category).slice(0, maxRows);
    for (const f of rows) lines.push(`- \`${f.id}\`${f.title ? ` ${f.title.replace(/[\r\n|]/g, " ").slice(0, 120)}` : ""}: ${f.detail}`);
    if (step.count > rows.length) lines.push(`- … ${step.count - rows.length} more in report.json`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

const UUID = /^[0-9a-f-]{36}$/i;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const list = (xs: readonly string[]) => xs.map(lit).join(", ");

/**
 * Pages through one table by its key (keyset, `pageSize` rows a query) up to `maxRows`. The key is a uuid or a run id
 * read back from the previous page; anything else stops the paging rather than being put into SQL.
 */
async function paged<T extends Record<string, unknown>>(query: ReadQuery, build: (after: string | null, limit: number) => string, key: keyof T, pageSize: number, maxRows: number): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  let after: string | null = null;
  for (;;) {
    const page: T[] = await query<T>(build(after, pageSize));
    rows.push(...page);
    if (rows.length > maxRows) return { rows: rows.slice(0, maxRows), truncated: true };
    if (page.length < pageSize) return { rows, truncated: false };
    const last = String(page[page.length - 1]![key]);
    if (!/^[0-9A-Za-z_.:-]{1,200}$/.test(last)) return { rows, truncated: true };
    after = last;
  }
}

const afterId = (col: string, after: string | null) => (after ? `and ${col}::text > ${lit(after)}` : "");
const iso = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const day = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/**
 * Reads the snapshot. Run `query` inside a READ ONLY transaction: every statement here is a SELECT, and the transaction
 * makes PostgreSQL refuse anything else.
 */
export async function readSnapshot(query: ReadQuery, opts: { pageSize?: number; maxRows?: number; gitFiles?: GitFile[] | null } = {}): Promise<Snapshot> {
  const pageSize = Math.max(1, opts.pageSize ?? 500);
  const maxRows = Math.max(1, opts.maxRows ?? 20_000);
  const truncated: string[] = [];
  const [{ now }] = (await query<{ now: unknown }>("select now() as now")) as [{ now: unknown }];

  const items = await paged<Record<string, unknown>>(
    query,
    (after, limit) => `select id::text as id, title, status, pipeline_state, post_id::text as post_id, target_date::text as target_date, pipeline_at,
        trashed_at is not null as trashed, brief ->> 'source' as source, brief ->> 'collection' as git_collection, brief ->> 'slug' as git_slug
      from seo_editorial_calendar where true ${afterId("id", after)} order by id::text limit ${limit}`,
    "id",
    pageSize,
    maxRows,
  );
  if (items.truncated) truncated.push("seo_editorial_calendar");
  const posts = await paged<Record<string, unknown>>(
    query,
    (after, limit) => `select id::text as id, collection, slug, title, status, deleted_at is not null as deleted from post where true ${afterId("id", after)} order by id::text limit ${limit}`,
    "id",
    pageSize,
    maxRows,
  );
  if (posts.truncated) truncated.push("post");
  const drafts = await paged<Record<string, unknown>>(
    query,
    (after, limit) => `select d.id::text as id, d.kind, d.status, d.article_id::text as article_id, d.calendar_id::text as calendar_id, d.thread_id = d.id::text as owned_by_run, d.updated_at,
        exists (select 1 from seo_flow_runs r where r.status in (${list(ACTIVE_RUN_STATUSES)}) and (r.draft_id = d.id or r.inputs ->> 'draft_id' = d.id::text)) as has_active_run
      from seo_drafts d where d.status in (${list(OPEN_DRAFT_STATUSES)}) ${afterId("d.id", after)} order by d.id::text limit ${limit}`,
    "id",
    pageSize,
    maxRows,
  );
  if (drafts.truncated) truncated.push("seo_drafts");
  const runs = await paged<Record<string, unknown>>(
    query,
    (after, limit) => `select run_id::text as run_id, flow_name, status, draft_id::text as draft_id, started_at, updated_at
      from seo_flow_runs where status in (${list(ACTIVE_RUN_STATUSES)}) ${afterId("run_id", after)} order by run_id::text limit ${limit}`,
    "run_id",
    pageSize,
    maxRows,
  );
  if (runs.truncated) truncated.push("seo_flow_runs");
  const topics = await paged<Record<string, unknown>>(
    query,
    (after, limit) => `select id::text as id, status, calendar_id::text as calendar_id from seo_topic_candidates where calendar_id is not null ${afterId("id", after)} order by id::text limit ${limit}`,
    "id",
    pageSize,
    maxRows,
  );
  if (topics.truncated) truncated.push("seo_topic_candidates");

  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
  return {
    now: iso(now)!,
    items: items.rows.map((r) => ({
      id: String(r.id),
      title: String(r.title ?? ""),
      status: String(r.status),
      pipeline_state: String(r.pipeline_state),
      post_id: str(r.post_id),
      target_date: day(r.target_date),
      pipeline_at: iso(r.pipeline_at),
      trashed: r.trashed === true,
      source: str(r.source),
      git_collection: str(r.git_collection),
      git_slug: str(r.git_slug),
    })),
    posts: posts.rows.map((r) => ({ id: String(r.id), collection: String(r.collection), slug: String(r.slug), title: String(r.title ?? ""), status: String(r.status), deleted: r.deleted === true })),
    drafts: drafts.rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind ?? "optimize"),
      status: String(r.status),
      article_id: str(r.article_id),
      calendar_id: str(r.calendar_id),
      owned_by_run: r.owned_by_run === true,
      updated_at: iso(r.updated_at)!,
      has_active_run: r.has_active_run === true,
    })),
    runs: runs.rows.map((r) => ({ run_id: String(r.run_id), flow_name: String(r.flow_name), status: String(r.status), draft_id: str(r.draft_id), started_at: iso(r.started_at)!, updated_at: iso(r.updated_at)! })),
    topics: topics.rows.filter((r) => UUID.test(String(r.calendar_id))).map((r) => ({ id: String(r.id), status: String(r.status), calendar_id: String(r.calendar_id) })),
    gitFiles: opts.gitFiles ?? null,
    truncated,
  };
}

/** content/<collection>/<slug>.mdx paths of a site repository's articles (the collections push-content.py sends). */
export function gitFilesOf(relativePaths: string[]): GitFile[] {
  const out: GitFile[] = [];
  for (const p of relativePaths) {
    const m = /^(?:.*\/)?content\/([^/]+)\/([^/]+)\.mdx$/.exec(p.replace(/\\/g, "/"));
    if (m && (ARTICLE_COLLECTIONS as readonly string[]).includes(m[1]!)) out.push({ collection: m[1]!, slug: m[2]! });
  }
  return out;
}

/**
 * The report from the live database, read in one READ ONLY transaction (PostgreSQL refuses any write in it) with a
 * statement timeout. Used by the MCP tool and the metrics; the script uses its own read-only connection.
 */
export async function readInventory(db: Db, opts: ClassifyOptions & { pageSize?: number; maxRows?: number } = {}): Promise<InventoryReport> {
  const snapshot = await db.transaction(async (tx) => {
    await tx.execute(sql`set transaction read only`);
    await tx.execute(sql`set local statement_timeout = '60s'`);
    const query: ReadQuery = async <T,>(text: string) => rowsOf<T>(await tx.execute(sql.raw(text)));
    return readSnapshot(query, opts);
  });
  return buildReport(snapshot, opts);
}
