import { sql } from "drizzle-orm";
import { diffWords } from "diff";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { applyChanges, blocksOf, validateChangeSet, type BaseSnapshot, type Change } from "../seo-intel/changeset";
import {
  assessRelease,
  extractDependencies,
  fencesOf,
  OBSOLETE_REPLACEMENTS,
  OUTDATED_PATTERNS,
  removedApi,
  type Dependency,
} from "./dependencies";
import { REVERIFY_WEEK_MS, reverifyCommandsFor, shownLine, type ReverifyCommand, type ReverifyResult } from "./reverify";

/**
 * Self-maintaining technical content (Phase 13, D-356). Builds on the weekly lab re-verification (D-291), its golden
 * outputs (D-299) and its session blocks (D-301), the optimisation drafts and review queue (D-21), the broken-link
 * checker, the release feeds and the registries (D-214), and the decay signals; it adds no service and calls no model.
 *
 * 1. **Inventory.** Each published article's dependencies (dependencies.ts) are stored per article version
 *    (seo_content_dependencies). The registries report each pinned package's latest release once a day; a new release
 *    is a dependency change, and the inventory names every article that uses the package.
 * 2. **Signals** (deterministic): a relevant newer release (major or minor), a removed Kubernetes API, obsolete
 *    configuration, a broken or moved documentation link, a new release in a release feed of a pinned project, a
 *    command that fails or prints something else at its re-verification, a decaying page, a check that is due.
 * 3. **Status**, one of eight, in this order: Awaiting approval, Correction proposed, Broken example, Documentation
 *    changed, Potentially outdated, Refresh recommended, Verification due, Current.
 * 4. **On a change**: the affected article's lab-verified commands are queued for re-verification (the next hourly
 *    reverify run takes them first), the impact is recorded, and where the fix is mechanical (a pinned version, a
 *    removed apiVersion with a compatible replacement, `docker-compose` → `docker compose`) a correction is proposed:
 *    a change set against the article's current version. Its commands run in the isolated lab first (the same reverify
 *    flow, with the corrected text); only when they pass does it become an optimisation draft in the review queue.
 *    Nothing here writes `post`: a person approves the draft, which publishes through the CMS's own update path
 *    (revision + audit). An article edited since the correction was made has the correction discarded, so human edits
 *    are never overwritten; a rejected correction is never proposed again for the same text.
 */

export const MAINTENANCE_STATUSES = ["current", "verification_due", "potentially_outdated", "broken_example", "documentation_changed", "refresh_recommended", "correction_proposed", "awaiting_approval"] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];
export const STATUS_LABELS: Record<MaintenanceStatus, string> = {
  current: "Current",
  verification_due: "Verification due",
  potentially_outdated: "Potentially outdated",
  broken_example: "Broken example",
  documentation_changed: "Documentation changed",
  refresh_recommended: "Refresh recommended",
  correction_proposed: "Correction proposed",
  awaiting_approval: "Awaiting approval",
};
/** Most urgent first; the status is the first one any signal (or the correction) points at. */
const ORDER: MaintenanceStatus[] = ["awaiting_approval", "correction_proposed", "broken_example", "documentation_changed", "potentially_outdated", "refresh_recommended", "verification_due", "current"];

export type SignalCode =
  | "version_behind"
  | "release_changed"
  | "deprecated_api"
  | "obsolete_config"
  | "missing_best_practice"
  | "broken_reference"
  | "documentation_moved"
  | "failed_command"
  | "output_changed"
  | "search_decline"
  | "verification_due";
export type Fix = { block: string; from: string; to: string; source: string | null };
export type Signal = {
  code: SignalCode;
  /** The status this signal points at; null: recorded for the editor, not a reason to act. */
  outcome: MaintenanceStatus | null;
  message: string;
  dependency?: string;
  source?: string;
  fix?: Fix;
};

/** A re-verification is overdue a day after its weekly slot. */
export const VERIFICATION_DUE_MS = REVERIFY_WEEK_MS + 24 * 3600 * 1000;
/** Audit records are kept this long. */
export const EVENT_RETENTION_DAYS = 180;
/** Ecosystems the registries answer for (release-versions.ts). */
const REGISTRY_ECOSYSTEMS = ["pypi", "npm", "terraform-provider"] as const;

export type SignalInput = {
  body: string;
  dependencies: (Dependency & { latestVersion?: string | null })[];
  reverify: { verdict: string | null; checkedAt: string | null; commands: number; drift: number; results: ReverifyResult[] } | null;
  links: Map<string, { status: string; finalUrl: string | null }>;
  releases: { name: string; title: string; url: string; publishedAt: string | null }[];
  decay: { dropPct: number | null } | null;
  since: string | null;
  now: Date;
};

const registryPage = (ecosystem: string | null, name: string, version: string) =>
  ecosystem === "pypi" ? `https://pypi.org/project/${name}/${version}/` : ecosystem === "npm" ? `https://www.npmjs.com/package/${name}/v/${version}` : ecosystem === "terraform-provider" ? `https://registry.terraform.io/providers/${name}/${version}` : null;

/** The text that pins a package in a command or file, and the same text on another version: the substitution. */
function versionFix(d: Dependency, latest: string): Fix | null {
  if (!d.block || !d.version) return null;
  const pin = d.ecosystem === "pypi" ? `${d.name}==${d.version}` : d.ecosystem === "npm" ? `${d.name}@${d.version}` : null;
  if (!pin) return null;
  const from = d.ref.toLowerCase().includes(pin.toLowerCase()) ? pin : null;
  if (!from) return null;
  return { block: d.block, from, to: from.replace(d.version, latest), source: registryPage(d.ecosystem, d.name, latest) };
}

/** Every maintenance signal of one article. Pure and deterministic, so the tests drive it directly. */
export function signalsFor(i: SignalInput): Signal[] {
  const out: Signal[] = [];
  const fences = new Map(fencesOf(i.body).map((f) => [f.id, f.code]));
  for (const d of i.dependencies) {
    if (d.kind === "package" && d.version && d.latestVersion) {
      const r = assessRelease(d.version, d.latestVersion);
      if (r.relevant) {
        const fix = versionFix(d, d.latestVersion);
        out.push({ code: "version_behind", outcome: "potentially_outdated", dependency: d.key, message: `${d.name} ${d.version}: ${r.why}.`, source: registryPage(d.ecosystem, d.name, d.latestVersion) ?? undefined, ...(fix ? { fix } : {}) });
      }
    }
    if (d.kind === "k8s_api" && d.version) {
      const gone = removedApi(d.version, d.name);
      if (gone) {
        const code = d.block ? fences.get(d.block) ?? "" : "";
        const fixable = gone.replacement && d.block && (!gone.needs || gone.needs.test(code));
        out.push({
          code: "deprecated_api",
          outcome: "potentially_outdated",
          dependency: d.key,
          message: `${d.name} ${d.version} was removed in Kubernetes ${gone.removedIn}${gone.replacement ? `; use ${gone.replacement}` : ""}${gone.replacement && !fixable ? " (the manifest needs more than a new apiVersion)" : ""}.`,
          source: gone.source,
          ...(fixable ? { fix: { block: d.block!, from: `apiVersion: ${d.version}`, to: `apiVersion: ${gone.replacement}`, source: gone.source } } : {}),
        });
      }
    }
    if (d.kind === "doc") {
      const l = i.links.get(d.name);
      if (l?.status === "broken") out.push({ code: "broken_reference", outcome: "documentation_changed", dependency: d.key, message: `A referenced page no longer answers: ${d.name.slice(0, 160)}.` });
      else if (l?.status === "redirect" && l.finalUrl) out.push({ code: "documentation_moved", outcome: "documentation_changed", dependency: d.key, message: `A referenced page moved to ${l.finalUrl.slice(0, 160)}.`, source: l.finalUrl });
    }
  }
  // Obsolete configuration and practices (the audit's own list, D-x outdated_tech), Kubernetes APIs handled above.
  const prose = i.body;
  for (const p of OUTDATED_PATTERNS) {
    if (/apiVersion/.test(p.re.source)) continue;
    const m = p.re.exec(prose);
    if (!m) continue;
    const rep = OBSOLETE_REPLACEMENTS.find((r) => r.label === p.label);
    const block = rep ? [...fences.entries()].find(([, code]) => rep.re.test(code))?.[0] : undefined;
    out.push({
      code: p.source || rep ? "obsolete_config" : "missing_best_practice",
      outcome: p.source || rep ? "potentially_outdated" : "refresh_recommended",
      message: p.source || rep ? `Outdated: ${p.label}.` : `Possibly outdated, check against current practice: ${p.label}.`,
      ...(p.source ? { source: p.source } : {}),
      ...(rep && block ? { fix: { block, from: rep.from, to: rep.to, source: p.source ?? null } } : {}),
    });
  }
  // New releases in the release feeds of projects the article pins or links.
  const pinned = new Map(i.dependencies.filter((d) => d.kind === "package" && d.version).map((d) => [d.name.split("/").pop()!.toLowerCase(), d]));
  const since = i.since ? Date.parse(i.since) : 0;
  for (const r of i.releases) {
    if (r.publishedAt && Date.parse(r.publishedAt) <= since) continue;
    const d = pinned.get(r.name.toLowerCase());
    const latest = /\d+(?:\.\d+)+/.exec(r.title)?.[0] ?? null;
    const rel = d ? assessRelease(d.version, latest) : null;
    out.push({
      code: "release_changed",
      outcome: rel?.relevant ? "potentially_outdated" : null,
      dependency: d?.key,
      message: `New release of ${r.name}: ${r.title.slice(0, 120)}${rel ? ` (${rel.why})` : ""}.`,
      source: r.url,
    });
  }
  const rv = i.reverify;
  if (rv) {
    if (rv.verdict === "broken") {
      const first = rv.results.find((x) => x.outcome === "broken");
      out.push({ code: "failed_command", outcome: "broken_example", message: `A command that passed the lab before fails now${first ? `: ${shownLine(first.command).slice(0, 120)}` : ""}.` });
    }
    if (rv.drift > 0) out.push({ code: "output_changed", outcome: "refresh_recommended", message: `${rv.drift} command${rv.drift === 1 ? " prints" : "s print"} something else than the approved output.` });
    if (rv.commands > 0 && (!rv.checkedAt || i.now.getTime() - Date.parse(rv.checkedAt) > VERIFICATION_DUE_MS)) {
      out.push({ code: "verification_due", outcome: "verification_due", message: rv.checkedAt ? `Last verified ${rv.checkedAt.slice(0, 10)}: a weekly check is overdue.` : "Its lab-verified commands were not re-verified yet." });
    }
  }
  if (i.decay) out.push({ code: "search_decline", outcome: "refresh_recommended", message: `Search clicks are declining${i.decay.dropPct != null ? ` (${Math.round(Math.abs(i.decay.dropPct) * (Math.abs(i.decay.dropPct) <= 1 ? 100 : 1))}% below trend)` : ""}.` });
  return out;
}

export type CorrectionState = "testing" | "passed" | "failed" | "submitted";
export type Correction = {
  fingerprint: string;
  baseVersion: number;
  changes: Change[];
  fixes: Fix[];
  codes: SignalCode[];
  state: CorrectionState;
  tested: boolean;
  createdAt: string;
  results?: { outcome: string; command: string; reason: string }[];
  note?: string;
};

/** The status of an article: the correction's, else the most urgent signal's, else Current. Pure. */
export function statusOf(signals: Signal[], correction: Pick<Correction, "state"> | null, draftOpen: boolean): MaintenanceStatus {
  if (correction?.state === "submitted" && draftOpen) return "awaiting_approval";
  if (correction && (correction.state === "testing" || correction.state === "passed")) return "correction_proposed";
  const pointed = new Set(signals.map((s) => s.outcome).filter((o): o is MaintenanceStatus => !!o));
  return ORDER.find((s) => pointed.has(s)) ?? "current";
}

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0");
};

/**
 * The mechanical correction of an article's fixable signals: one code_block change per block, each substitution applied
 * to that block only. Null when nothing is fixable. Pure.
 */
export function proposeCorrection(base: Pick<BaseSnapshot, "body" | "version">, signals: Signal[], now = new Date()): Omit<Correction, "state" | "tested"> | null {
  const fixes = signals.flatMap((s) => (s.fix ? [{ ...s.fix, code: s.code }] : []));
  if (!fixes.length) return null;
  const blocks = new Map(fencesOf(base.body).map((f) => [f.id, f]));
  const sources = new Map(blocksOf(base.body).map((b) => [b.id, b]));
  const changes: Change[] = [];
  const used: Fix[] = [];
  const groups = new Map<string, typeof fixes>();
  for (const f of fixes) groups.set(f.block, [...(groups.get(f.block) ?? []), f]);
  for (const [id, group] of groups) {
    const b = sources.get(id);
    if (!b || !blocks.has(id)) continue;
    let after = b.source;
    const applied: typeof group = [];
    for (const f of group) {
      if (!after.includes(f.from) || f.from === f.to) continue;
      after = after.split(f.from).join(f.to);
      applied.push(f);
    }
    if (after === b.source || !applied.length) continue;
    used.push(...applied.map((f) => ({ block: f.block, from: f.from, to: f.to, source: f.source })));
    changes.push({
      id: `c${changes.length + 1}`,
      type: "code_block",
      location: { blockId: id, headingPath: b.headingPath || null, field: null },
      before: b.source,
      after,
      rationale: `Content maintenance: ${applied.map((f) => `${f.from.trim()} → ${f.to.trim()}`).join("; ")}.`,
      evidenceRef: [],
      sourceUrls: [...new Set(applied.map((f) => f.source).filter((s): s is string => !!s))],
      origin: "rules",
      decision: "pending",
      edited: null,
      flags: [],
    });
  }
  if (!changes.length) return null;
  const codes = [...new Set(fixes.filter((f) => used.some((u) => u.block === f.block && u.from === f.from)).map((f) => f.code))];
  return { fingerprint: hash(`${base.version}\n${used.map((f) => `${f.block}:${f.from}>${f.to}`).sort().join("\n")}`), baseVersion: base.version, changes, fixes: used, codes, createdAt: now.toISOString() };
}

/** A command as the correction rewrites it (its block's substitutions applied); unchanged when none touches it. */
export function correctedCommand(command: string, fixes: Fix[]): string {
  let out = command;
  for (const f of fixes) if (out.includes(f.from)) out = out.split(f.from).join(f.to);
  return out;
}

// --- Storage ------------------------------------------------------------------------------------------------------

const iso = (v: string | Date | null | undefined) => (v == null ? null : new Date(v).toISOString());
const json = (raw: unknown) => (typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw);

async function event(db: Db, postId: string, kind: string, detail: Record<string, unknown>, runId: string | null = null) {
  await db.execute(sql`insert into seo_post_maintenance_events (post_id, kind, run_id, detail) values (${postId}, ${kind}, ${runId}, ${JSON.stringify(detail)}::jsonb)`);
}

type PostRow = { id: string; title: string; collection: string; slug: string; body: string; version: number; published_at: string | Date | null; description: string; seo_title: string | null; seo_description: string | null; updated_at: string | Date | null };

/** The commands the lab ran before (reverify.ts), for the inventory's `verified` mark and the correction's lab run. */
const verifiedCommands = (db: Db, postId: string): Promise<ReverifyCommand[]> => reverifyCommandsFor(db, postId);

/** Rebuilds the article's inventory when its version changed since the last scan; keeps known latest releases. */
export async function rebuildInventory(db: Db, post: Pick<PostRow, "id" | "body" | "version">, commands: string[], known: number | null): Promise<boolean> {
  if (known === post.version) return false;
  const deps = extractDependencies(post.body ?? "", commands);
  await db.transaction(async (tx) => {
    const keys = deps.map((d) => d.key);
    await tx.execute(sql`delete from seo_content_dependencies where post_id = ${post.id} and not (key = any(${`{${keys.map((k) => `"${k.replace(/["\\]/g, "\\$&")}"`).join(",")}}`}::text[]))`);
    for (const d of deps) {
      await tx.execute(sql`
        insert into seo_content_dependencies (post_id, key, kind, ecosystem, name, version, ref, block, verified, post_version)
        values (${post.id}, ${d.key}, ${d.kind}, ${d.ecosystem}, ${d.name}, ${d.version}, ${d.ref}, ${d.block}, ${d.verified}, ${post.version})
        on conflict (post_id, key) do update set ref = excluded.ref, block = excluded.block, verified = excluded.verified, post_version = excluded.post_version`);
    }
  });
  return true;
}

export type ReleaseLookup = (q: { ecosystem: string; name: string }) => Promise<{ latest: string | null } | null>;

/** The registries' answer (release-versions.ts, official APIs only), null when they fail. */
async function registryLookup(q: { ecosystem: string; name: string }) {
  const { releaseVersionsCallback } = await import("./release-versions");
  const r = await releaseVersionsCallback({ ecosystem: q.ecosystem, name: q.name }).catch(() => null);
  return r && "latest" in r ? { latest: r.latest?.version ?? null } : null;
}

/**
 * The latest release of pinned packages not looked up in the last 20 hours, at most `max` lookups. A latest version
 * that changed is a dependency change: every article that uses the package gets an audit record. Returns the posts.
 */
export async function refreshReleases(db: Db, lookup: ReleaseLookup, now: Date, max = 40, postId?: string): Promise<{ looked: number; changed: Set<string> }> {
  const rows = rowsOf<{ ecosystem: string; name: string; latest: string | null }>(
    await db.execute(sql`
      select ecosystem, name, max(latest_version) as latest from seo_content_dependencies
      where kind = 'package' and ecosystem in (${sql.join(REGISTRY_ECOSYSTEMS.map((e) => sql`${e}`), sql`, `)}) and version is not null
        ${postId ? sql`and post_id = ${postId}` : sql``}
      group by ecosystem, name
      having max(latest_checked_at) is null or max(latest_checked_at) < ${new Date(now.getTime() - 20 * 3600 * 1000).toISOString()}
      order by max(latest_checked_at) nulls first, name limit ${max}`),
  );
  const changed = new Set<string>();
  for (const r of rows) {
    const got = await lookup({ ecosystem: r.ecosystem, name: r.name }).catch(() => null);
    if (!got) continue;
    await db.execute(sql`update seo_content_dependencies set latest_checked_at = ${now.toISOString()}, latest_version = coalesce(${got.latest}, latest_version) where kind = 'package' and ecosystem = ${r.ecosystem} and name = ${r.name}`);
    if (got.latest && r.latest && got.latest !== r.latest) {
      const affected = rowsOf<{ post_id: string; version: string | null }>(await db.execute(sql`select distinct post_id, version from seo_content_dependencies where kind = 'package' and ecosystem = ${r.ecosystem} and name = ${r.name}`));
      for (const a of affected) {
        changed.add(a.post_id);
        await event(db, a.post_id, "dependency_changed", { ecosystem: r.ecosystem, name: r.name, from: r.latest, to: got.latest, used: a.version, relevance: assessRelease(a.version, got.latest) });
      }
    }
  }
  return { looked: rows.length, changed };
}

type MaintRow = { status: MaintenanceStatus; signals: unknown; correction: unknown; correction_run_id: string | null; draft_id: string | null; dismissed: unknown; applied_fixes: unknown; inventory_version: number | null };

async function maintRow(db: Db, postId: string): Promise<MaintRow | null> {
  const [r] = rowsOf<MaintRow>(await db.execute(sql`select status, signals, correction, correction_run_id, draft_id, dismissed, applied_fixes, inventory_version from seo_post_maintenance where post_id = ${postId}`));
  return r ?? null;
}

const correctionOf = (raw: unknown) => (json(raw) as Correction | null) ?? null;

export type ScanResult = { postId: string; status: MaintenanceStatus; signals: number; changedStatus: boolean; requestedReverify: boolean; correction: CorrectionState | null };

/**
 * Scans one published article: inventory, signals, correction, status. `changed`: a dependency of this article changed
 * in this scan (its commands are queued for re-verification). Idempotent: a second scan with nothing new writes the
 * same row and no event.
 */
export async function scanPost(db: Db, postId: string, opts: { now?: Date; changed?: boolean } = {}): Promise<ScanResult | null> {
  const now = opts.now ?? new Date();
  const [post] = rowsOf<PostRow>(
    await db.execute(sql`select id, title, collection, slug, body, version, published_at, description, seo_title, seo_description, updated_at from post where id = ${postId} and status = 'published' and deleted_at is null`),
  );
  if (!post) return null;
  const prev = await maintRow(db, postId);
  // The correction's draft first: an approved one changes which commands the lab re-runs (applied_fixes).
  let correction = correctionOf(prev?.correction);
  let draftId = prev?.draft_id ?? null;
  const dismissed = new Set((json(prev?.dismissed) as string[] | null) ?? []);
  const appliedBefore = (json(prev?.applied_fixes) as { from: string; to: string }[] | null) ?? [];
  let applied = appliedBefore;
  let draftOpen = false;
  let requested = false;
  if (draftId) {
    const [d] = rowsOf<{ status: string }>(await db.execute(sql`select status from seo_drafts where id = ${draftId}`));
    draftOpen = !!d && ["ready_for_review", "scheduled", "publishing", "generating"].includes(d.status);
    if (correction?.state === "submitted" && !draftOpen) {
      if (d?.status === "published") {
        // An editor approved it: its commands are re-verified in their corrected form from now on.
        const fixes = correction.fixes;
        applied = [...applied.filter((a) => !fixes.some((f) => f.from === a.from)), ...fixes.map((f) => ({ from: f.from, to: f.to }))].slice(-50);
        await db.execute(sql`update seo_post_maintenance set applied_fixes = ${JSON.stringify(applied)}::jsonb, updated_at = now() where post_id = ${postId}`);
        await event(db, postId, "correction_applied", { fingerprint: correction.fingerprint, draftId });
      } else {
        if (d?.status === "rejected") dismissed.add(correction.fingerprint);
        await event(db, postId, "correction_discarded", { fingerprint: correction.fingerprint, reason: d?.status === "rejected" ? "an editor rejected the draft" : `its draft is ${d?.status ?? "gone"}` });
      }
      correction = null;
      draftId = null;
    }
  }
  const commands = await verifiedCommands(db, postId);
  await rebuildInventory(db, post, commands.map((c) => c.command), prev?.inventory_version ?? null);

  const deps = rowsOf<Dependency & { latest_version: string | null }>(
    await db.execute(sql`select key, kind, ecosystem, name, version, ref, block, verified, latest_version from seo_content_dependencies where post_id = ${postId} order by kind, name`),
  ).map((d) => ({ ...d, latestVersion: d.latest_version }));
  const [rv] = rowsOf<{ verdict: string | null; checked_at: string | Date | null; commands: number; drift: number; results: unknown; run_id: string | null; requested_at: string | Date | null }>(
    await db.execute(sql`select verdict, checked_at, commands, drift, results, run_id, requested_at from seo_post_reverify where post_id = ${postId}`),
  );
  const docs = deps.filter((d) => d.kind === "doc").map((d) => d.name);
  const links = new Map(
    docs.length
      ? rowsOf<{ url: string; status: string; final_url: string | null }>(await db.execute(sql`select url, status, final_url from seo_link_checks where url in (${sql.join(docs.map((u) => sql`${u}`), sql`, `)})`)).map((l) => [l.url, { status: l.status, finalUrl: l.final_url }])
      : [],
  );
  const lastVerified = rv?.verdict === "passed" ? iso(rv.checked_at) : null;
  const since = lastVerified ?? iso(post.published_at);
  const projects = [...new Set(deps.filter((d) => (d.kind === "package" && d.version) || d.kind === "github_repo").map((d) => d.name.toLowerCase()))];
  const releases = projects.length ? await releaseItems(db, projects, since) : [];
  const [decay] = rowsOf<{ drop_pct: number | null }>(
    await db.execute(sql`select drop_pct from seo_ml_decay_signals where decaying and page in (${`/${post.collection}/${post.slug}`}, ${`/${post.collection}/${post.slug}/`}) order by computed_at desc limit 1`),
  );
  const rvResults = json(rv?.results);
  const reverify = rv ? { verdict: rv.verdict, checkedAt: iso(rv.checked_at), commands: Number(rv.commands) || commands.length, drift: Number(rv.drift) || 0, results: Array.isArray(rvResults) ? (rvResults as ReverifyResult[]) : [] } : commands.length ? { verdict: null, checkedAt: null, commands: commands.length, drift: 0, results: [] } : null;
  const signals = signalsFor({ body: post.body ?? "", dependencies: deps, reverify, links, releases, decay: decay ? { dropPct: decay.drop_pct == null ? null : Number(decay.drop_pct) } : null, since, now });

  // A correction is discarded when the article was edited since it was made (human edits are never overwritten).
  if (correction && correction.state !== "failed" && correction.baseVersion !== post.version && !(correction.state === "submitted" && draftOpen)) {
    await event(db, postId, "correction_discarded", { fingerprint: correction.fingerprint, reason: `the article was edited (version ${correction.baseVersion} → ${post.version}); its text is kept as edited` });
    correction = null;
  }
  // A correction that passed its test while another draft was open goes to review once that draft is decided.
  if (correction?.state === "passed" && !draftOpen) {
    const sub = await submitCorrection(db, post, correction);
    correction = afterSubmit(correction, sub);
    if (sub.draftId) {
      draftId = sub.draftId;
      draftOpen = true;
    }
  }
  // 1. A dependency change, or a new reason to doubt the examples: the commands are re-executed in the lab first.
  const prevCodes = new Set(((json(prev?.signals) as Signal[] | null) ?? []).map((s) => `${s.code}:${s.dependency ?? ""}`));
  const fresh = signals.filter((s) => s.outcome === "potentially_outdated" && !prevCodes.has(`${s.code}:${s.dependency ?? ""}`));
  const appliedNow = applied !== appliedBefore;
  if ((opts.changed || fresh.length || appliedNow) && commands.length && !rv?.run_id && !rv?.requested_at && correction?.state !== "testing") {
    await requestCheck(db, postId, commands.length);
    await event(db, postId, "reverification_requested", { reason: appliedNow ? ["an approved correction changed its commands"] : fresh.length ? fresh.map((s) => s.message).slice(0, 5) : ["a dependency released a new version"] });
    requested = true;
  }
  // 2. Once that check has reported (none pending), a mechanical correction is proposed and regression-tested.
  const checkPending = commands.length > 0 && (requested || !!rv?.run_id || !!rv?.requested_at);
  if ((!correction || correction.state === "failed") && !checkPending && !draftOpen) {
    const proposed = proposeCorrection(post, signals, now);
    if (proposed && !dismissed.has(proposed.fingerprint) && proposed.fingerprint !== correction?.fingerprint) {
      const started = await startCorrection(db, post, proposed, commands);
      if (started) {
        correction = started.correction;
        draftId = started.draftId ?? draftId;
        draftOpen = !!started.draftId;
        requested = started.requested;
      }
    }
  }
  // A correction under test whose request a running check absorbed is queued again (the next run takes it first).
  if (correction?.state === "testing" && !requested) {
    const [now2] = rowsOf<{ run_id: string | null; requested_at: string | Date | null }>(await db.execute(sql`select run_id, requested_at from seo_post_reverify where post_id = ${postId}`));
    if (!now2?.run_id && !now2?.requested_at) await requestCheck(db, postId, commands.length);
  }
  const status = statusOf(signals, correction, draftOpen);
  const tested = deps.filter((d) => d.verified && d.version && (d.kind === "package" || d.kind === "image")).map((d) => ({ name: d.name, version: d.version })).slice(0, 12);
  await db.execute(sql`
    insert into seo_post_maintenance (post_id, status, signals, tested_versions, last_verified_at, inventory_version, correction, draft_id, dismissed, applied_fixes, scanned_at, updated_at)
    values (${postId}, ${status}, ${JSON.stringify(signals)}::jsonb, ${JSON.stringify(tested)}::jsonb, ${lastVerified}, ${post.version}, ${correction ? JSON.stringify(correction) : null}::jsonb, ${draftId}, ${JSON.stringify([...dismissed])}::jsonb, ${JSON.stringify(applied)}::jsonb, ${now.toISOString()}, now())
    on conflict (post_id) do update set status = excluded.status, signals = excluded.signals, tested_versions = excluded.tested_versions,
      last_verified_at = excluded.last_verified_at, inventory_version = excluded.inventory_version, correction = excluded.correction,
      draft_id = excluded.draft_id, dismissed = excluded.dismissed, applied_fixes = excluded.applied_fixes, scanned_at = excluded.scanned_at, updated_at = now()`);
  const changedStatus = (prev?.status ?? "current") !== status;
  if (changedStatus) {
    await event(db, postId, "status_changed", { from: prev?.status ?? null, to: status, reasons: signals.filter((s) => s.outcome === status).map((s) => s.message).slice(0, 5) });
    log.info("content maintenance status changed", { operation: "content_maintenance", postId, from: prev?.status ?? null, to: status });
  }
  return { postId, status, signals: signals.length, changedStatus, requestedReverify: requested, correction: correction?.state ?? null };
}

/** Release-feed items (D-x release feeds: PyPI and GitHub release feeds of the news desk) for these projects. */
async function releaseItems(db: Db, projects: string[], since: string | null) {
  const rows = rowsOf<{ url: string; title: string; published_at: string | Date | null }>(
    await db.execute(sql`
      select i.url, i.title, i.published_at from news_items i join news_sources s on s.id = i.source_id
      where s.type = 'github_releases' ${since ? sql`and coalesce(i.published_at, i.fetched_at) > ${since}` : sql``}
      order by coalesce(i.published_at, i.fetched_at) desc limit 200`),
  );
  const out: SignalInput["releases"] = [];
  for (const r of rows) {
    const gh = /github\.com\/repos\/([^/]+\/[^/]+)\/|github\.com\/([^/]+\/[^/]+)\/releases/.exec(r.url);
    const pypi = /pypi\.org\/project\/([^/]+)\//.exec(r.url);
    const name = (gh?.[1] ?? gh?.[2] ?? pypi?.[1] ?? "").toLowerCase();
    if (!name) continue;
    const short = name.split("/").pop()!;
    if (!projects.includes(name) && !projects.includes(short)) continue;
    if (out.some((o) => o.name === name)) continue; // the newest only
    out.push({ name: projects.includes(name) ? name : short, title: r.title, url: r.url, publishedAt: iso(r.published_at) });
  }
  return out;
}

/** Queues the post first for the next reverify run (as Re-verify does, without starting a run now). */
async function requestCheck(db: Db, postId: string, commands: number) {
  await db.execute(sql`
    insert into seo_post_reverify (post_id, requested_at, requested_by, commands, updated_at) values (${postId}, now(), 'content maintenance', ${commands}, now())
    on conflict (post_id) do update set requested_at = coalesce(seo_post_reverify.requested_at, now()), requested_by = coalesce(seo_post_reverify.requested_by, 'content maintenance'), updated_at = now()
    where seo_post_reverify.run_id is null`);
}

/**
 * Starts a proposed correction: validated as a change set; when it rewrites a lab-verified command it is tested in the
 * lab first (state testing); otherwise its regression check is a scan of the corrected text (the fixed signals are gone
 * and no new one appears) and it goes to review at once. Null when it cannot be proposed (an open draft, invalid).
 */
async function startCorrection(db: Db, post: PostRow, c: Omit<Correction, "state" | "tested">, commands: ReverifyCommand[]) {
  const [open] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_drafts where article_id = ${post.id} and status in ('generating', 'ready_for_review', 'generation_failed', 'scheduled', 'publishing') limit 1`));
  if (open) return null; // one open draft per article: the correction waits until that one is decided
  const base = baseOf(post);
  const v = validateChangeSet(base, structuredClone(c.changes), await maintenanceValidation(db, post.id), diffWords);
  if (v.errors.length) {
    log.warn("content maintenance correction not valid", { operation: "content_maintenance", postId: post.id, reason: v.errors.slice(0, 3).join("; ") });
    return null;
  }
  const touched = commands.filter((cmd) => correctedCommand(cmd.command, c.fixes) !== cmd.command);
  await event(db, post.id, "correction_proposed", { fingerprint: c.fingerprint, fixes: c.fixes.map((f) => `${f.from} → ${f.to}`), labCommands: touched.length });
  if (touched.length) {
    await requestCheck(db, post.id, commands.length);
    await event(db, post.id, "reverification_requested", { reason: ["regression test of the proposed correction"] });
    return { correction: { ...c, state: "testing" as const, tested: true }, requested: true, draftId: null };
  }
  // No lab command changes: the regression check is the scan of the corrected text.
  const after = applyChanges(base, c.changes).body;
  const left = signalsFor({ body: after, dependencies: extractDependencies(after), reverify: null, links: new Map(), releases: [], decay: null, since: null, now: new Date() }).filter((s) => s.fix);
  const ok = !left.some((s) => c.fixes.some((f) => f.from === s.fix!.from));
  const correction: Correction = { ...c, state: ok ? "passed" : "failed", tested: false, note: ok ? "No lab-verified command changes: the corrected text was scanned again and the fixed signals are gone." : "The corrected text still shows the same problems." };
  await event(db, post.id, "correction_tested", { fingerprint: c.fingerprint, passed: ok, lab: false });
  if (!ok) return { correction, requested: false, draftId: null };
  const sub = await submitCorrection(db, post, correction);
  return { correction: afterSubmit(correction, sub), requested: false, draftId: sub.draftId };
}

const baseOf = (p: PostRow): BaseSnapshot => ({ collection: p.collection, slug: p.slug, title: p.title, description: p.description, seoTitle: p.seo_title, seoDescription: p.seo_description, body: p.body ?? "", version: Number(p.version), updatedAt: iso(p.updated_at) });

async function maintenanceValidation(db: Db, postId: string) {
  const { getSeoSettings } = await import("../seo-intel/settings");
  const { validationContext } = await import("../seo-intel/drafts");
  return validationContext(db, await getSeoSettings(), postId, ["freshness"]);
}

/**
 * The tested correction becomes an optimisation draft waiting in the review queue (never published here). Only a draft
 * that content maintenance reserved itself is filled: another flow's draft still being generated is never taken over
 * (its writer would overwrite the correction). Another open draft: the correction waits and is submitted by a later
 * scan once that draft is decided. An article edited since: the next scan discards it. Invalid: it fails.
 */
type Submitted = { draftId: string } | { draftId: null; why: "waiting" | "edited" | "invalid"; reason?: string };
async function submitCorrection(db: Db, post: PostRow, c: Correction): Promise<Submitted> {
  if (c.baseVersion !== Number(post.version)) return { draftId: null, why: "edited" };
  const { reserveDraft } = await import("../seo-intel/drafts");
  const base = baseOf(post);
  const d = await reserveDraft(db, post.id, base, "maintenance");
  if (d.status !== "generating" || d.changes.length || d.trigger !== "maintenance" || d.thread_id) return { draftId: null, why: "waiting" };
  const v = validateChangeSet(base, c.changes, await maintenanceValidation(db, post.id), diffWords);
  if (v.errors.length) {
    const reason = `Content maintenance: ${v.errors.slice(0, 3).join("; ")}`.slice(0, 1000);
    await db.execute(sql`update seo_drafts set status = 'superseded', failure_reason = ${reason}, updated_at = now() where id = ${d.id}`);
    return { draftId: null, why: "invalid", reason };
  }
  const summary = `Content maintenance (${c.codes.join(", ")}): ${c.fixes.map((f) => `${f.from.trim()} → ${f.to.trim()}`).join("; ")}. ${c.tested ? "Its changed commands passed the isolated lab before this draft was made." : c.note ?? ""}`.slice(0, 1000);
  await db.execute(sql`
    update seo_drafts set status = 'ready_for_review', changes = ${JSON.stringify(c.changes)}::jsonb, flags = ${JSON.stringify(v.flags.filter((f) => !f.changeId))}::jsonb,
      summary = ${summary}, categories = '{freshness}'::text[], generated_at = now(), updated_at = now(), prompt_version = 'content-maintenance-v1'
    where id = ${d.id}`);
  await event(db, post.id, "correction_submitted", { fingerprint: c.fingerprint, draftId: d.id });
  log.info("content maintenance correction submitted for review", { operation: "content_maintenance", postId: post.id, draftId: d.id });
  return { draftId: d.id };
}

/** The correction after a submission attempt: submitted, failed (invalid), or passed and waiting (with why). */
function afterSubmit(c: Correction, s: Submitted): Correction {
  if (!("why" in s)) return { ...c, state: "submitted" };
  if (s.why === "invalid") return { ...c, state: "failed", note: s.reason ?? "The correction is no longer a valid change." };
  if (s.why === "waiting") return { ...c, state: "passed", note: "Passed its test; it goes to review once the article's open draft is decided." };
  return c;
}

// --- The reverify flow's hooks --------------------------------------------------------------------------------------

/**
 * Called when a reverify run claims a post (reverify.ts): while the post's correction is being tested, the run gets the
 * corrected commands (no golden output to compare with: their output may differ by design) and the correction notes
 * the run. Otherwise the commands are returned unchanged.
 */
export async function commandsForClaim(db: Db, postId: string, runId: string, commands: ReverifyCommand[]): Promise<{ commands: ReverifyCommand[]; correction: boolean }> {
  const row = await maintRow(db, postId);
  const c = correctionOf(row?.correction);
  if (!c || c.state !== "testing") return { commands, correction: false };
  await db.execute(sql`update seo_post_maintenance set correction_run_id = ${runId}, updated_at = now() where post_id = ${postId}`);
  // Every command runs without a golden output or an expected-output marker: a new version may print something else by
  // design, and the test asks whether the corrected example still runs, not whether it prints the same text.
  return {
    correction: true,
    commands: commands.map((cmd) => {
      const lab = cmd.lab ? (Object.fromEntries(Object.entries(cmd.lab).filter(([k]) => k !== "expect")) as ReverifyCommand["lab"]) : undefined;
      return { ...cmd, command: correctedCommand(cmd.command, c.fixes), expected: null, expectedFrom: null, expectedAt: null, ...(lab ? { lab } : {}) };
    }),
  };
}

/**
 * Called with a reverify report (reverify.ts): when the run tested the post's correction, its results decide the
 * correction (all ran and none broke: it goes to review; one broke: it failed) and the live post's own verdict is not
 * touched. Returns null when the run was an ordinary check.
 */
export async function reportForCorrection(db: Db, postId: string, runId: string, results: Pick<ReverifyResult, "outcome" | "command" | "reason">[]): Promise<CorrectionState | null> {
  const row = await maintRow(db, postId);
  const c = correctionOf(row?.correction);
  if (!c || row?.correction_run_id !== runId) return null;
  const broken = results.filter((r) => r.outcome === "broken");
  const passed = results.filter((r) => r.outcome === "passed");
  const kept = results.map((r) => ({ outcome: r.outcome, command: shownLine(r.command).slice(0, 200), reason: r.reason.slice(0, 300) }));
  let next: Correction;
  if (broken.length) next = { ...c, state: "failed", results: kept, note: `${broken.length} corrected command${broken.length === 1 ? "" : "s"} failed in the lab: the correction is not proposed.` };
  else if (!passed.length) next = { ...c, state: "testing", results: kept, note: "The lab could not run the corrected commands; they are tried again at the next run." };
  else next = { ...c, state: "passed", results: kept };
  await event(db, postId, "correction_tested", { fingerprint: c.fingerprint, passed: next.state === "passed", broken: broken.length, ran: passed.length + broken.length, lab: true }, runId);
  let draftId: string | null = null;
  if (next.state === "passed") {
    const [post] = rowsOf<PostRow>(await db.execute(sql`select id, title, collection, slug, body, version, published_at, description, seo_title, seo_description, updated_at from post where id = ${postId}`));
    if (post) {
      const sub = await submitCorrection(db, post, next);
      draftId = sub.draftId;
      next = afterSubmit(next, sub);
    }
  }
  await db.execute(sql`update seo_post_maintenance set correction = ${JSON.stringify(next)}::jsonb, correction_run_id = null, ${draftId ? sql`draft_id = ${draftId},` : sql``} updated_at = now() where post_id = ${postId}`);
  if (next.state === "testing") await requestCheck(db, postId, results.length);
  return next.state;
}

/** Minimal audit record of an ordinary verification run (no output: the golden-output policy keeps one per command). */
export async function recordVerificationRun(db: Db, postId: string, runId: string, summary: { verdict: string; passed: number; broken: number; unchecked: number; drift: number }) {
  await event(db, postId, "verification_run", summary, runId);
}

// --- The emergency control ------------------------------------------------------------------------------------------

/**
 * KAN-162 (D-395, D-439): under Drain or Stop no content maintenance starts, neither the daily scan in the legacy worker
 * nor Check now: no Lab check is queued and no correction goes to review until the mode is back to Normal or Human
 * approval only. (With the SEO agent on, the agent itself refuses the scan's flow.) Returns why it waits, or null.
 */
export async function maintenanceHold(): Promise<string | null> {
  const { getStoredEditorialSettings, MODE_LABELS } = await import("./settings");
  const s = await getStoredEditorialSettings();
  if (s.mode !== "drain" && s.mode !== "stop") return null;
  return `The emergency control is set to ${MODE_LABELS[s.mode]}, so content maintenance waits. It runs again once the mode is back to Normal or Human approval only.`;
}

// --- The daily job --------------------------------------------------------------------------------------------------

export type MaintenanceRun = { posts: number; scanned: number; lookups: number; dependencyChanges: number; statuses: Partial<Record<MaintenanceStatus, number>>; requested: number; corrections: number; failed: number; decisions?: number };

/**
 * The daily content maintenance scan (SEO job `content_maintenance`): every published article's inventory, the
 * registries' latest releases (bounded), then each article's signals, correction and status. Deterministic, no model,
 * nothing published. One article failing is logged and skipped.
 */
export async function runContentMaintenance(opts: { db?: Db; now?: Date; lookup?: ReleaseLookup; maxLookups?: number } = {}): Promise<MaintenanceRun> {
  const db = opts.db ?? (await getDb());
  const now = opts.now ?? new Date();
  const posts = rowsOf<{ id: string; body: string; version: number; inv: number | null }>(
    await db.execute(sql`select p.id, p.body, p.version, m.inventory_version as inv from post p left join seo_post_maintenance m on m.post_id = p.id where p.status = 'published' and p.deleted_at is null order by p.id`),
  );
  // 1. Inventories first, so the release lookups see every article's pins.
  for (const p of posts) {
    if (p.inv === Number(p.version)) continue;
    const cmds = await verifiedCommands(db, p.id);
    await rebuildInventory(db, p, cmds.map((c) => c.command), p.inv);
  }
  const rel = await refreshReleases(db, opts.lookup ?? registryLookup, now, opts.maxLookups ?? 40);
  const out: MaintenanceRun = { posts: posts.length, scanned: 0, lookups: rel.looked, dependencyChanges: rel.changed.size, statuses: {}, requested: 0, corrections: 0, failed: 0 };
  for (const p of posts) {
    try {
      const r = await scanPost(db, p.id, { now, changed: rel.changed.has(p.id) });
      if (!r) continue;
      out.scanned++;
      out.statuses[r.status] = (out.statuses[r.status] ?? 0) + 1;
      if (r.requestedReverify) out.requested++;
      if (r.correction) out.corrections++;
    } catch (e) {
      out.failed++;
      log.warn("content maintenance scan of a post failed", { operation: "content_maintenance", postId: p.id, err: e });
    }
  }
  await db.execute(sql`delete from seo_post_maintenance_events where created_at < ${new Date(now.getTime() - EVENT_RETENTION_DAYS * 86_400_000).toISOString()}`);
  // KAN-163 (D-386): each published Calendar article's content decision, from the statuses just written. Never fails the scan.
  try {
    const { refreshArticleDecisions } = await import("./decision-store");
    out.decisions = (await refreshArticleDecisions(db, now)).changed;
  } catch (e) {
    log.warn("content decisions could not be refreshed", { operation: "content_maintenance", err: e });
  }
  log.info("content maintenance scan done", { operation: "content_maintenance", ...out, statuses: JSON.stringify(out.statuses) });
  return out;
}

// --- What people see ------------------------------------------------------------------------------------------------

export type MaintenanceView = {
  status: MaintenanceStatus;
  label: string;
  signals: Signal[];
  testedVersions: { name: string; version: string }[];
  lastVerifiedAt: string | null;
  scannedAt: string | null;
  correction: (Pick<Correction, "state" | "fixes" | "note" | "results" | "tested" | "createdAt"> & { draftId: string | null }) | null;
  inventory: { kind: string; count: number }[];
  dependencies: { kind: string; name: string; version: string | null; latest: string | null; verified: boolean }[];
};

/** The editor's and the Calendar's view of one article; null before its first scan. */
export async function maintenanceForPost(postId: string, db?: Db): Promise<MaintenanceView | null> {
  db ??= await getDb();
  const [r] = rowsOf<{ status: MaintenanceStatus; signals: unknown; tested_versions: unknown; last_verified_at: string | Date | null; scanned_at: string | Date | null; correction: unknown; draft_id: string | null }>(
    await db.execute(sql`select status, signals, tested_versions, last_verified_at, scanned_at, correction, draft_id from seo_post_maintenance where post_id = ${postId}`),
  );
  if (!r) return null;
  const deps = rowsOf<{ kind: string; name: string; version: string | null; latest_version: string | null; verified: boolean }>(
    await db.execute(sql`select kind, name, version, latest_version, verified from seo_content_dependencies where post_id = ${postId} and kind <> 'doc' order by kind, name limit 60`),
  );
  const counts = rowsOf<{ kind: string; n: number }>(await db.execute(sql`select kind, count(*)::int as n from seo_content_dependencies where post_id = ${postId} group by kind order by kind`));
  const c = correctionOf(r.correction);
  return {
    status: r.status,
    label: STATUS_LABELS[r.status],
    signals: (json(r.signals) as Signal[]) ?? [],
    testedVersions: (json(r.tested_versions) as { name: string; version: string }[]) ?? [],
    lastVerifiedAt: iso(r.last_verified_at),
    scannedAt: iso(r.scanned_at),
    correction: c ? { state: c.state, fixes: c.fixes, note: c.note, results: c.results, tested: c.tested, createdAt: c.createdAt, draftId: r.draft_id } : null,
    inventory: counts.map((x) => ({ kind: x.kind, count: Number(x.n) })),
    dependencies: deps.map((d) => ({ kind: d.kind, name: d.name, version: d.version, latest: d.latest_version, verified: d.verified })),
  };
}

export type MaintenanceAttention = { id: string; title: string; href: string; status: MaintenanceStatus; label: string; reason: string };

/**
 * Live articles that need an editor (the Calendar's Needs attention). Broken examples are listed by the
 * re-verification row already, and Verification due is the schedule's own business, so neither is repeated here.
 */
export async function maintenanceAttention(db?: Db): Promise<MaintenanceAttention[]> {
  db ??= await getDb();
  const rows = rowsOf<{ id: string; title: string; status: MaintenanceStatus; signals: unknown; draft_id: string | null; correction: unknown }>(
    await db.execute(sql`
      select p.id, p.title, m.status, m.signals, m.draft_id, m.correction from seo_post_maintenance m
      join post p on p.id = m.post_id and p.status = 'published' and p.deleted_at is null
      where m.status in ('potentially_outdated', 'documentation_changed', 'refresh_recommended', 'correction_proposed', 'awaiting_approval')
      order by array_position(array['awaiting_approval', 'correction_proposed', 'documentation_changed', 'potentially_outdated', 'refresh_recommended'], m.status), m.updated_at desc
      limit 100`),
  );
  return rows.map((r) => {
    const signals = (json(r.signals) as Signal[]) ?? [];
    const reason = r.status === "awaiting_approval" ? "a tested correction waits in the review queue" : r.status === "correction_proposed" ? (correctionOf(r.correction)?.state === "passed" ? "a tested correction waits for the article's open draft to be decided" : "a correction is being tested in the lab") : (signals.find((s) => s.outcome === r.status)?.message ?? "");
    return { id: r.id, title: r.title, href: r.status === "awaiting_approval" && r.draft_id ? `/admin/review/${r.draft_id}` : `/admin/posts/${r.id}`, status: r.status, label: STATUS_LABELS[r.status], reason: reason.slice(0, 200) };
  });
}

/** Status per published article, for the Calendar (published items). */
export async function maintenanceStatuses(postIds: string[], db?: Db): Promise<Map<string, MaintenanceStatus>> {
  if (!postIds.length) return new Map();
  db ??= await getDb();
  const rows = rowsOf<{ post_id: string; status: MaintenanceStatus }>(await db.execute(sql`select post_id, status from seo_post_maintenance where post_id in (${sql.join(postIds.map((id) => sql`${id}`), sql`, `)})`));
  return new Map(rows.map((r) => [r.post_id, r.status]));
}

/**
 * What readers see: the latest applicable verification date (the last re-verification that passed, while no command
 * is broken) and the versions the verified commands pin. Null when the article was never verified or is broken now.
 */
export async function readerVerification(postId: string, db?: Db): Promise<{ verifiedAt: string; versions: { name: string; version: string }[] } | null> {
  db ??= await getDb();
  const [r] = rowsOf<{ verdict: string | null; checked_at: string | Date | null; tested: unknown }>(
    await db.execute(sql`select r.verdict, r.checked_at, m.tested_versions as tested from seo_post_reverify r left join seo_post_maintenance m on m.post_id = r.post_id where r.post_id = ${postId}`),
  );
  if (!r || r.verdict !== "passed" || !r.checked_at) return null;
  return { verifiedAt: iso(r.checked_at)!, versions: ((json(r.tested) as { name: string; version: string }[] | null) ?? []).slice(0, 8) };
}

