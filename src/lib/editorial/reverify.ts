import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import type { Actor } from "../posts";
import { LAB_COMMAND_MAX } from "./lab-transcript";

/**
 * Weekly re-verification of published posts (D-291, KAN-131).
 *
 * Owner decision, 2026-12-14: the commands of each published post that passed the lab are run again once a week, one
 * post at a time, spread across the week. No model is called: reverify_published_flow (seo-agent/app/flows/reverify.py)
 * runs the stored commands in the lab exactly as they passed, and reports each one here.
 *
 * - **Which commands.** The lab recordings of the post's latest calendar draft (`seo_drafts.document.lab_evidence`,
 *   D-202): the `verify` ones (the article's marked commands, not the writer's capture_output calls) that exited 0,
 *   once per mode and command, and only while the command is still in the live post's text (an edit may remove it).
 *   Since D-301 (KAN-138) a recording says which block it was, its session and markers: the passing blocks and the
 *   earlier blocks of their sessions are handed out, and the flow runs a session's blocks together again, as the draft
 *   lab did; older recordings (exit 0, once per mode and command) run one at a time.
 * - **When.** The schedule `reverify-published-posts` starts the flow every hour, unless a peek at `/editorial/reverify/next`
 *   says nothing is due (G-PERF-3: then no pod starts and the schedule shows "skipped"); the flow asks the same call.
 *   A post is due a week after its last check (never checked: due now). One due post is handed out per slot, and the slots
 *   are a week split over the posts with commands, so 84 such posts get one every 2 hours. A person's Re-verify request
 *   is handed out first, at any time. The flow takes posts one by one, and only one run of it goes at a time.
 * - **A break.** A command that now fails (not one the lab could not run: a missing tool, no pod, no answer) makes the
 *   verdict `broken`: the Calendar's Needs attention lists the post and the editor shows what broke. The live post is
 *   never changed or unpublished. The next check that passes (weekly, or Re-verify after the post is fixed) clears it.
 * - **Golden output (D-299, KAN-134).** Owner decision, 2026-12-14: one stored output per command, the latest good one
 *   (no history). It is the stdout of the command's latest passing lab recording (one whose output did not miss its
 *   expected output, KAN-125), or the output an editor accepted after it (`seo_post_reverify.golden`, migration 0096),
 *   whichever is newer: a new passing lab run replaces an accepted output, and accepting replaces the recording. The
 *   flow compares each passing run with it (exact, or SEO_LAB_EXPECT_SIMILARITY when set); a difference is `drift`, a
 *   warning (Needs attention and the editor), never a break. Accept new output makes the new output the golden one.
 */

export const REVERIFY_FLOW = "reverify_published_flow";
export const REVERIFY_WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * D-301 (KAN-138): how the draft lab ran a block, kept on its recording since D-301 (seo-agent lab_verify.py
 * `recording_recipe`): its place among the draft's marked blocks, its `# lab:session=NAME`, its fence's lab attributes
 * (KAN-125 markers), expected output, the draft's hidden setup and teardown, and the block's outcome there. Passed to
 * the flow as it is; the flow rebuilds the blocks from it and runs a session's blocks together again.
 */
export type ReverifyLab = { block: number; session: string | null; outcome?: string } & Record<string, unknown>;
/** `expected`: the command's golden output (D-299); null when there is none to compare with. `lab`: D-301. */
export type ReverifyCommand = {
  evidenceId: string | null;
  mode: "sandbox" | "k3s-ro";
  command: string;
  expected: string | null;
  expectedFrom: "lab" | "accepted" | null;
  expectedAt: string | null;
  lab?: ReverifyLab;
};
export type ReverifyResult = {
  evidenceId: string | null;
  mode: string;
  command: string;
  outcome: "passed" | "broken" | "unchecked";
  reason: string;
  exitCode: number | null;
  /** D-299: it passed but printed something else than its golden output (a warning), with the new output. */
  drift?: boolean;
  driftReason?: string;
  output?: string;
  /** D-301: the block of the draft and its session, for a result from a recording with its recipe. */
  block?: number | null;
  session?: string | null;
};
/** D-299: outputs editors accepted, one per command (`mode\ncommand`), the latest only. */
export type AcceptedOutputs = Record<string, { output: string; acceptedAt: string; acceptedBy: string | null }>;
export type Verdict = "passed" | "broken" | "unchecked";

export const goldenKey = (mode: string, command: string) => `${mode}\n${command.trim()}`;

/** KAN-126's session tags, which the published article does not have (seo-agent lab_session.py strip_session_tags). */
const TAG_LINE = /^[ \t]*#[ \t]*lab:(?:session|background|wait|export)\b.*$/;
const TAG_TRAILING = /[ \t]+#[ \t]*lab:(?:session|background|wait|export)\b.*$/;

/** The first line of a command as readers see it: session tags left out. */
export function shownLine(command: string): string {
  return command.split("\n").filter((l) => !TAG_LINE.test(l)).map((l) => l.replace(TAG_TRAILING, "").trim()).find(Boolean) ?? "";
}

/** All of a command's lines as readers see them: session tags left out, each trimmed, blank lines dropped. */
export function shownLines(command: string): string[] {
  return command.split("\n").filter((l) => !TAG_LINE.test(l)).map((l) => l.replace(TAG_TRAILING, "").trim()).filter(Boolean);
}

/**
 * Whether the whole command is still in the article: every line, in order, as consecutive lines of the body
 * (indentation, blank lines and session tags aside). Matching only the first line kept an edited block's old result.
 * `body` may be given as `shownLines(body)` to match many commands against one body.
 */
export function commandInBody(body: string | readonly string[], command: string): boolean {
  const lines = typeof body === "string" ? shownLines(body) : body;
  const want = shownLines(command);
  if (!want.length) return false;
  outer: for (let i = 0; i + want.length <= lines.length; i++) {
    for (let j = 0; j < want.length; j++) if (lines[i + j] !== want[j]) continue outer;
    return true;
  }
  return false;
}

function labOf(r: Record<string, unknown>): ReverifyLab | null {
  const lab = r.lab;
  if (!lab || typeof lab !== "object" || Array.isArray(lab)) return null;
  const l = lab as Record<string, unknown>;
  if (!Number.isInteger(l.block)) return null;
  return { ...l, block: l.block as number, session: typeof l.session === "string" && l.session ? l.session : null };
}

/**
 * The commands to run again. Each carries its golden output (D-299): the newer of its latest good recording and an
 * accepted output. Pure.
 *
 * - Recordings since D-301 (with `lab`): each block that passed the draft lab, and every block of its session before it
 *   (the shell it needs), once per block, in block order, while the whole command (session tags left out) is still in
 *   the post's text. A block's own recording is its golden output when it passed with its expected output.
 * - Older recordings: the `verify` recordings that exited 0, once per mode and command, still in the post's text; the
 *   flow runs them one at a time, as before D-301.
 */
export function reverifyCommands(evidence: unknown, body: string, accepted: AcceptedOutputs = {}): ReverifyCommand[] {
  const list = Array.isArray(evidence) ? evidence : [];
  const seen = new Map<string, ReverifyCommand>();
  const out: ReverifyCommand[] = [];
  const blocks = new Map<number, ReverifyCommand & { lab: ReverifyLab }>();
  const bodyLines = shownLines(body);
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    const mode = r.mode === "k3s-ro" ? "k3s-ro" : r.mode === "sandbox" ? "sandbox" : null;
    const command = typeof r.command === "string" ? r.command.trim() : "";
    if (r.via !== "verify" || !mode || !command) continue;
    const lab = labOf(r);
    if (lab) {
      if (blocks.has(lab.block) || !commandInBody(bodyLines, command)) continue;
      const good = lab.outcome === "passed" && r.output_mismatch !== true;
      blocks.set(lab.block, {
        evidenceId: typeof r.id === "string" ? r.id : null, mode, command, lab,
        expected: good && typeof r.stdout === "string" ? r.stdout : null, expectedFrom: good ? "lab" : null, expectedAt: good && typeof r.captured_at === "string" ? r.captured_at : null,
      });
      continue;
    }
    if (Number(r.exit_code) !== 0) continue;
    if (!commandInBody(bodyLines, command)) continue;
    const key = goldenKey(mode, command);
    // A recording whose output missed its expected output (KAN-125) is not a good output: it is never the golden one.
    const good = r.output_mismatch !== true;
    const at = typeof r.captured_at === "string" ? r.captured_at : null;
    const prev = seen.get(key);
    if (!prev) {
      const c: ReverifyCommand = { evidenceId: typeof r.id === "string" ? r.id : null, mode, command, expected: null, expectedFrom: null, expectedAt: null };
      seen.set(key, c);
      out.push(c);
    }
    const c = seen.get(key)!;
    // The recordings are in the order they ran: a later good one replaces the golden output (the latest good only).
    if (good) Object.assign(c, { evidenceId: typeof r.id === "string" ? r.id : c.evidenceId, expected: typeof r.stdout === "string" ? r.stdout : "", expectedFrom: "lab", expectedAt: at });
  }
  const drafted = [...blocks.values()].sort((a, b) => a.lab.block - b.lab.block);
  const passed = drafted.filter((c) => c.lab.outcome === "passed");
  const needed = drafted.filter((c) => c.lab.outcome === "passed" || (c.lab.session && passed.some((p) => p.lab.session === c.lab.session && p.lab.block > c.lab.block)));
  out.unshift(...needed);
  for (const c of out) {
    const a = accepted[goldenKey(c.mode, c.command)];
    if (a && typeof a.output === "string" && (!c.expectedAt || Date.parse(a.acceptedAt) > Date.parse(c.expectedAt))) Object.assign(c, { expected: a.output, expectedFrom: "accepted", expectedAt: a.acceptedAt });
  }
  return out;
}

/** "35 min", "1 h 48 min", "2 days 3 h". */
export function span(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} days ${h % 24} h` : `${d} days`;
}

export type Candidate = { postId: string; title: string; publishedAt: string | null; checkedAt: string | null; requestedAt: string | null };

/**
 * Which post a run takes now, and why (in words for the run log). Pure.
 * A person's request first (oldest first). Otherwise one due post per slot: the slots are a week split over the
 * `total` posts with commands, counted from the last scheduled claim. Never checked first, then the oldest check.
 */
export function pickNext(cands: Candidate[], total: number, now: Date, lastDueClaim: Date | null, weekMs = REVERIFY_WEEK_MS): { post: Candidate | null; requested: boolean; reason: string } {
  const requested = cands.filter((c) => c.requestedAt).sort((a, b) => a.requestedAt!.localeCompare(b.requestedAt!));
  if (requested.length) return { post: requested[0]!, requested: true, reason: "a person asked for it (Re-verify)" };
  if (total === 0) return { post: null, requested: false, reason: "no published post has commands that passed the lab before" };
  const every = weekMs / total;
  const posts = `${total} published post${total === 1 ? "" : "s"}`;
  if (lastDueClaim && now.getTime() - lastDueClaim.getTime() < every) {
    return { post: null, requested: false, reason: `the next post is due in ${span(every - (now.getTime() - lastDueClaim.getTime()))}: one every ${span(every)}, so the ${posts} with lab-verified commands each get one check a week` };
  }
  const due = cands
    .filter((c) => !c.checkedAt || now.getTime() - Date.parse(c.checkedAt) >= weekMs)
    .sort((a, b) => (a.checkedAt ?? "").localeCompare(b.checkedAt ?? "") || (a.publishedAt ?? "").localeCompare(b.publishedAt ?? ""));
  if (!due.length) return { post: null, requested: false, reason: `each of the ${posts} with lab-verified commands was checked in the last 7 days` };
  const p = due[0]!;
  return { post: p, requested: false, reason: p.checkedAt ? `its last check was ${span(now.getTime() - Date.parse(p.checkedAt))} ago` : "it was never re-verified" };
}

type PostRow = {
  id: string;
  title: string;
  collection: string;
  slug: string;
  body: string;
  published_at: string | Date | null;
  calendar_id: string | null;
  evidence: unknown;
  run_id: string | null;
  checked_at: string | Date | null;
  requested_at: string | Date | null;
  verdict: string | null;
  golden: unknown;
  fixes?: unknown;
};

const iso = (v: string | Date | null | undefined) => (v == null ? null : new Date(v).toISOString());

/** Published posts whose latest calendar draft holds lab recordings, with their re-verification row. */
async function publishedWithEvidence(db: Db, postId?: string): Promise<PostRow[]> {
  return rowsOf<PostRow>(
    await db.execute(sql`
      with latest as (
        select distinct on (d.article_id) d.article_id, d.calendar_id, d.document
        from seo_drafts d where d.kind in ('new_article', 'git_import') and d.calendar_id is not null
        order by d.article_id, d.created_at desc
      )
      select p.id, p.title, p.collection, p.slug, p.body, p.published_at, l.calendar_id, l.document -> 'lab_evidence' as evidence,
        r.run_id, r.checked_at, r.requested_at, r.verdict, r.golden, m.applied_fixes as fixes
      from post p join latest l on l.article_id = p.id
      left join seo_post_reverify r on r.post_id = p.id
      left join seo_post_maintenance m on m.post_id = p.id
      where p.status = 'published' and p.deleted_at is null and jsonb_typeof(l.document -> 'lab_evidence') = 'array'
        ${postId ? sql`and p.id = ${postId}` : sql``}`),
  );
}

const evidenceOf = (raw: unknown) => (typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw);
const acceptedOf = (raw: unknown): AcceptedOutputs => {
  const v = evidenceOf(raw);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as AcceptedOutputs) : {};
};
/**
 * D-356: the recordings with the substitutions of corrections an editor approved (content maintenance). A recording is
 * rewritten only while the corrected text is in the article (a rolled-back correction leaves the original); it then has
 * no golden output or expected-output marker (its output may differ by design) and is re-verified as before. Pure.
 */
export function rewriteEvidence(evidence: unknown, body: string, fixes: unknown): unknown {
  const list = Array.isArray(fixes) ? (fixes as { from?: unknown; to?: unknown }[]).filter((f) => typeof f?.from === "string" && typeof f?.to === "string" && f.from) : [];
  if (!list.length || !Array.isArray(evidence)) return evidence;
  return evidence.map((e) => {
    if (!e || typeof e !== "object" || typeof (e as { command?: unknown }).command !== "string") return e;
    const r = e as Record<string, unknown> & { command: string };
    let fixed = r.command;
    for (const f of list) fixed = fixed.split(f.from as string).join(f.to as string);
    if (fixed === r.command || !commandInBody(body, fixed)) return e;
    const lab = r.lab && typeof r.lab === "object" ? Object.fromEntries(Object.entries(r.lab as Record<string, unknown>).filter(([k]) => k !== "expect")) : r.lab;
    return { ...r, command: fixed, stdout: null, output_mismatch: true, corrected: true, ...(lab ? { lab } : {}) };
  });
}

const commandsOf = (r: PostRow) => reverifyCommands(rewriteEvidence(evidenceOf(r.evidence), r.body ?? "", evidenceOf(r.fixes)), r.body ?? "", acceptedOf(r.golden));

/** The commands a published post's re-verification runs (content maintenance's inventory and correction tests). */
export async function reverifyCommandsFor(db: Db, postId: string): Promise<ReverifyCommand[]> {
  const [r] = await publishedWithEvidence(db, postId);
  return r ? commandsOf(r) : [];
}

/** A callback error for the agent; loaded on use, as git-import.ts does. */
async function fail(message: string, status: number, code: string): Promise<never> {
  const { CallbackError } = await import("../seo-agent/callbacks");
  throw new CallbackError(message, status, code);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const nextSchema = z.object({ runId: z.string().min(1).max(80), peek: z.boolean().optional() });

/**
 * POST /editorial/reverify/next — the post this run checks now, claimed for it, with its commands; or `{post: null,
 * reason}`. A claim whose run ended without a report is let go first (that post is due again at once).
 *
 * G-PERF-3 (Phase 10): with `peek: true` nothing is claimed or changed; the answer only says whether a run started now
 * would get a post (`due`), so the schedule dispatcher starts no pod for an hour with nothing due. A claim held by a run
 * that is no longer active counts as free, as the real call would let it go.
 */
export async function reverifyNextCallback(body: unknown, now = new Date()) {
  const p = nextSchema.safeParse(body ?? {});
  if (!p.success) return fail("Invalid request: runId is required.", 400, "invalid");
  const runId = p.data.runId;
  const db = await getDb();
  if (p.data.peek) return reverifyPeek(db, now);
  await db.execute(sql`
    update seo_post_reverify r set run_id = null, updated_at = now(),
      note = 'The run ' || r.run_id || ' ended without reporting, so this post was not checked then; it is due again.'
    where r.run_id is not null and r.run_id <> ${runId}
      and not exists (select 1 from seo_flow_runs f where f.run_id::text = r.run_id and f.status in ('queued', 'running', 'retrying'))`);
  const rows = await publishedWithEvidence(db);
  const withCommands = rows.map((r) => ({ r, commands: commandsOf(r) })).filter((x) => x.commands.length > 0);
  const [last] = rowsOf<{ at: string | Date | null }>(await db.execute(sql`select max(due_claimed_at) as at from seo_post_reverify`));
  const free = withCommands.filter((x) => !x.r.run_id);
  const cands: Candidate[] = free.map(({ r }) => ({ postId: r.id, title: r.title, publishedAt: iso(r.published_at), checkedAt: iso(r.checked_at), requestedAt: iso(r.requested_at) }));
  const pick = pickNext(cands, withCommands.length, now, last?.at ? new Date(last.at) : null);
  if (!pick.post) return { post: null, reason: pick.reason, posts: withCommands.length };
  const chosen = free.find((x) => x.r.id === pick.post!.postId)!;
  // The claim is conditional: a second run asking at the same moment gets nothing for this post.
  const claimed = rowsOf<{ post_id: string }>(
    await db.execute(sql`
      insert into seo_post_reverify (post_id, run_id, claimed_at, due_claimed_at, commands, updated_at)
      values (${chosen.r.id}, ${runId}, ${now.toISOString()}, ${pick.requested ? null : now.toISOString()}, ${chosen.commands.length}, now())
      on conflict (post_id) do update set run_id = excluded.run_id, claimed_at = excluded.claimed_at,
        due_claimed_at = coalesce(excluded.due_claimed_at, seo_post_reverify.due_claimed_at), commands = excluded.commands,
        requested_at = null, updated_at = now()
      where seo_post_reverify.run_id is null
      returning post_id`),
  );
  if (!claimed.length) return { post: null, reason: "another run took this post at the same moment", posts: withCommands.length };
  const r = chosen.r;
  // D-356: while a content-maintenance correction of this post is being tested, the run gets its corrected commands.
  const { commandsForClaim } = await import("./maintenance");
  const handed = await commandsForClaim(db, r.id, runId, chosen.commands).catch((err: unknown) => {
    log.warn("content maintenance claim hook failed", { operation: "reverify", postId: r.id, err });
    return { commands: chosen.commands, correction: false };
  });
  log.info("re-verification post handed out", { operation: "reverify", postId: r.id, runId, requested: pick.requested, commands: chosen.commands.length, correction: handed.correction });
  return {
    post: { id: r.id, title: r.title, path: `/${r.collection}/${r.slug}`, calendarId: r.calendar_id, lastCheckedAt: iso(r.checked_at), lastVerdict: r.verdict },
    commands: handed.commands,
    requested: pick.requested,
    reason: handed.correction ? "testing a proposed correction of this post's examples (content maintenance)" : pick.reason,
    posts: withCommands.length,
  };
}

/** G-PERF-3: whether a run started now would get a post, without claiming one or letting a stale claim go. */
async function reverifyPeek(db: Db, now: Date): Promise<{ post: null; due: boolean; reason: string; posts: number; commands?: undefined; requested?: undefined }> {
  const rows = await publishedWithEvidence(db);
  const withCommands = rows.map((r) => ({ r, commands: commandsOf(r) })).filter((x) => x.commands.length > 0);
  const claimed = withCommands.map((x) => x.r.run_id).filter((id): id is string => !!id);
  const active = new Set(
    claimed.length
      ? rowsOf<{ run_id: string }>(
          await db.execute(sql`select run_id::text as run_id from seo_flow_runs where run_id::text in (${sql.join(claimed.map((id) => sql`${id}`), sql`, `)}) and status in ('queued', 'running', 'retrying')`),
        ).map((r) => r.run_id)
      : [],
  );
  const [last] = rowsOf<{ at: string | Date | null }>(await db.execute(sql`select max(due_claimed_at) as at from seo_post_reverify`));
  const cands: Candidate[] = withCommands
    .filter(({ r }) => !r.run_id || !active.has(r.run_id))
    .map(({ r }) => ({ postId: r.id, title: r.title, publishedAt: iso(r.published_at), checkedAt: iso(r.checked_at), requestedAt: iso(r.requested_at) }));
  const pick = pickNext(cands, withCommands.length, now, last?.at ? new Date(last.at) : null);
  return { post: null, due: !!pick.post, reason: pick.reason, posts: withCommands.length };
}

const reportSchema = z.object({
  runId: z.string().min(1).max(80),
  postId: z.string().regex(UUID),
  results: z
    .array(
      z.object({
        evidenceId: z.string().max(80).nullable().default(null),
        mode: z.string().max(20),
        command: z.string().max(LAB_COMMAND_MAX),
        outcome: z.enum(["passed", "broken", "unchecked"]),
        reason: z.string().max(1000).default(""),
        exitCode: z.number().int().nullable().default(null),
        drift: z.boolean().optional(),
        driftReason: z.string().max(1000).optional(),
        // the lab keeps at most 12 000 characters of stdout (seo-agent STDOUT_MAX)
        output: z.string().max(12_000).optional(),
        // D-301: the block of the draft and its session, for a result from a recording with its recipe.
        block: z.number().int().nullable().default(null),
        session: z.string().max(40).nullable().default(null),
      }),
    )
    .max(50),
  note: z.string().max(1000).nullable().default(null),
});

/** The verdict of one check. Nothing checked (the lab could not run them) keeps an earlier break: it says nothing new. */
export function verdictOf(results: Pick<ReverifyResult, "outcome">[], previous: string | null): Verdict {
  if (results.some((r) => r.outcome === "broken")) return "broken";
  if (results.some((r) => r.outcome === "passed")) return "passed";
  return previous === "broken" ? "broken" : "unchecked";
}

/**
 * POST /editorial/reverify/report — the check's results. Stored on the post's row; a report from a run that does not
 * hold the post is ignored. The live post is not touched.
 */
export async function reverifyReportCallback(body: unknown) {
  const p = reportSchema.safeParse(body ?? {});
  if (!p.success) return fail(`Invalid request: ${p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const b = p.data;
  const db = await getDb();
  const [row] = rowsOf<{ run_id: string | null; verdict: string | null; broken_since: string | Date | null }>(
    await db.execute(sql`select run_id, verdict, broken_since from seo_post_reverify where post_id = ${b.postId}`),
  );
  if (!row || row.run_id !== b.runId) return { ok: true, ignored: true };
  // D-356: a run that tested a proposed correction decides the correction; the live post's verdict and outputs stay.
  const maintenance = await import("./maintenance");
  const corrected = await maintenance.reportForCorrection(db, b.postId, b.runId, b.results).catch((err: unknown) => {
    log.warn("content maintenance report hook failed", { operation: "reverify", postId: b.postId, err });
    return null;
  });
  if (corrected) {
    await db.execute(sql`update seo_post_reverify set run_id = null, last_run_id = ${b.runId}, note = ${`The run ${b.runId} tested a proposed correction (${corrected}); this post's own check is still due.`}, updated_at = now() where post_id = ${b.postId}`);
    await maintenance.scanPost(db, b.postId).catch((err: unknown) => log.warn("content maintenance scan failed", { operation: "reverify", postId: b.postId, err }));
    log.info("re-verification tested a correction", { operation: "reverify", postId: b.postId, runId: b.runId, correction: corrected });
    return { ok: true, correction: corrected };
  }
  const verdict = verdictOf(b.results, row.verdict);
  const n = (o: string) => b.results.filter((r) => r.outcome === o).length;
  // D-299: only a passed command drifts; the new output is kept only with the drift (Accept new output takes it).
  const results = b.results.map(({ drift, driftReason, output, ...r }) => (drift && r.outcome === "passed" ? { ...r, drift: true, driftReason: driftReason ?? "", output: output ?? "" } : r));
  const drifted = results.filter((r) => "drift" in r).length;
  const brokenSince = verdict === "broken" ? (row.verdict === "broken" && row.broken_since ? iso(row.broken_since) : new Date().toISOString()) : null;
  // A check that ran nothing keeps the earlier break's results: they are still what is known about the post.
  const keepResults = verdict === "broken" && n("broken") === 0;
  await db.execute(sql`
    update seo_post_reverify set run_id = null, verdict = ${verdict}, checked_at = now(), last_run_id = ${b.runId},
      ${keepResults ? sql`` : sql`commands = ${b.results.length}, passed = ${n("passed")}, broken = ${n("broken")}, unchecked = ${n("unchecked")}, drift = ${drifted}, results = ${JSON.stringify(results)}::jsonb,`}
      note = ${b.note}, broken_since = ${brokenSince}, updated_at = now()
    where post_id = ${b.postId}`);
  log.info("re-verification reported", { operation: "reverify", postId: b.postId, runId: b.runId, verdict, passed: n("passed"), broken: n("broken"), unchecked: n("unchecked"), drift: drifted });
  // D-356: a minimal audit record of the run (counts only), then the post's maintenance status from the new verdict.
  try {
    await maintenance.recordVerificationRun(db, b.postId, b.runId, { verdict, passed: n("passed"), broken: n("broken"), unchecked: n("unchecked"), drift: drifted });
    await maintenance.scanPost(db, b.postId);
  } catch (err) {
    log.warn("content maintenance after a re-verification failed", { operation: "reverify", postId: b.postId, err });
  }
  return { ok: true, verdict };
}

export type ReverifyStatus = {
  commands: number;
  verdict: Verdict | null;
  checkedAt: string | null;
  running: boolean;
  requestedAt: string | null;
  brokenSince: string | null;
  results: ReverifyResult[];
  note: string | null;
  /** D-299: commands that passed but printed something else than their golden output at the last check. */
  drift: number;
};

/** The editor's re-verification panel for a published post, or null when it has no command to run again. */
export async function reverifyForPost(postId: string, db?: Db): Promise<ReverifyStatus | null> {
  db ??= await getDb();
  const [r] = await publishedWithEvidence(db, postId);
  const commands = r ? commandsOf(r).length : 0;
  const [row] = rowsOf<{ verdict: Verdict | null; checked_at: string | Date | null; run_id: string | null; requested_at: string | Date | null; broken_since: string | Date | null; results: unknown; note: string | null; drift: number | null }>(
    await db.execute(sql`select verdict, checked_at, run_id, requested_at, broken_since, results, note, drift from seo_post_reverify where post_id = ${postId}`),
  );
  if (!commands && !row) return null;
  const results = evidenceOf(row?.results);
  return {
    commands,
    verdict: row?.verdict ?? null,
    checkedAt: iso(row?.checked_at),
    running: !!row?.run_id,
    requestedAt: iso(row?.requested_at),
    brokenSince: iso(row?.broken_since),
    results: Array.isArray(results) ? (results as ReverifyResult[]) : [],
    note: row?.note ?? null,
    drift: Number(row?.drift) || 0,
  };
}

export class ReverifyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Re-verify (the editor's button): the post is handed to the next run first, and the flow is started now. A post with
 * no command left to run has its row (and so any flag) removed.
 */
export async function requestReverify(actor: Pick<Actor, "label">, postId: string, opts: { db?: Db; kickoff?: (flow: typeof REVERIFY_FLOW, inputs: Record<string, unknown>, o: { actor?: string }) => Promise<{ run_id: string; existing: boolean }> } = {}) {
  const db = opts.db ?? (await getDb());
  const [post] = rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${postId} and deleted_at is null`));
  if (!post) throw new ReverifyError("Post not found.", 404);
  if (post.status !== "published") throw new ReverifyError("Only a published post is re-verified: a draft's commands run when it is checked.", 409);
  const status = await reverifyForPost(postId, db);
  if (!status?.commands) {
    await db.execute(sql`delete from seo_post_reverify where post_id = ${postId}`);
    return { started: false, cleared: true, message: "This post has no command that passed the lab before (or none is left in its text), so there is nothing to re-verify." };
  }
  await db.execute(sql`
    insert into seo_post_reverify (post_id, requested_at, requested_by, commands, updated_at) values (${postId}, now(), ${actor.label}, ${status.commands}, now())
    on conflict (post_id) do update set requested_at = coalesce(seo_post_reverify.requested_at, now()), requested_by = ${actor.label}, updated_at = now()`);
  const kickoff = opts.kickoff ?? (async (flow, inputs, o) => (await import("../seo-agent/client")).kickoff(flow, inputs, o));
  try {
    const r = await kickoff(REVERIFY_FLOW, {}, { actor: actor.label });
    return {
      started: true,
      runId: r.run_id,
      message: r.existing
        ? "A re-verification run is going: it takes this post before it ends, or the next hourly run does."
        : `Re-verifying ${status.commands} command${status.commands === 1 ? "" : "s"} in the lab; this page shows the result when the run ends.`,
    };
  } catch (e) {
    const { AgentError } = await import("../seo-agent/client");
    if (!(e instanceof AgentError)) throw e;
    log.warn("reverify flow did not start; the post waits for the next scheduled run", { operation: "reverify", postId, reason: e.message });
    return { started: false, message: `The SEO agent did not start the run (${e.message}); the post is first in line for the next hourly run.` };
  }
}

export type BrokenPost = { id: string; title: string; href: string; broken: number; since: string | null; first: string };

/** Live posts whose last re-verification broke (the Calendar's Needs attention). */
export async function brokenLivePosts(db?: Db): Promise<BrokenPost[]> {
  db ??= await getDb();
  const rows = rowsOf<{ id: string; title: string; broken: number; broken_since: string | Date | null; results: unknown }>(
    await db.execute(sql`
      select p.id, p.title, r.broken, r.broken_since, r.results from seo_post_reverify r
      join post p on p.id = r.post_id and p.status = 'published' and p.deleted_at is null
      where r.verdict = 'broken' order by r.broken_since nulls last, p.title`),
  );
  return rows.map((r) => {
    const results = evidenceOf(r.results);
    const first = (Array.isArray(results) ? (results as ReverifyResult[]) : []).find((x) => x.outcome === "broken");
    return { id: r.id, title: r.title, href: `/admin/posts/${r.id}`, broken: Number(r.broken) || 0, since: iso(r.broken_since), first: first ? shownLine(first.command).slice(0, 120) : "" };
  });
}

export type DriftPost = { id: string; title: string; href: string; drift: number; first: string };

/** D-299: live posts whose commands still pass but printed something else than their golden output (a warning). */
export async function driftLivePosts(db?: Db): Promise<DriftPost[]> {
  db ??= await getDb();
  const rows = rowsOf<{ id: string; title: string; drift: number; results: unknown }>(
    await db.execute(sql`
      select p.id, p.title, r.drift, r.results from seo_post_reverify r
      join post p on p.id = r.post_id and p.status = 'published' and p.deleted_at is null
      where r.drift > 0 order by r.checked_at nulls last, p.title`),
  );
  return rows.map((r) => {
    const results = evidenceOf(r.results);
    const first = (Array.isArray(results) ? (results as ReverifyResult[]) : []).find((x) => x.drift);
    return { id: r.id, title: r.title, href: `/admin/posts/${r.id}`, drift: Number(r.drift) || 0, first: first ? shownLine(first.command).slice(0, 120) : "" };
  });
}

const acceptSchema = z.object({ mode: z.enum(["sandbox", "k3s-ro"]), command: z.string().min(1).max(LAB_COMMAND_MAX) });

/**
 * Accept new output (D-299): the output the last check printed becomes the command's golden output, replacing the one
 * stored (one per command, no history), and the warning goes. Only a command that drifted at the last check.
 */
export async function acceptReverifyOutput(actor: Pick<Actor, "label">, postId: string, body: unknown, db?: Db) {
  const p = acceptSchema.safeParse(body ?? {});
  if (!p.success) throw new ReverifyError("Invalid request: mode and command are required.", 400);
  db ??= await getDb();
  const [row] = rowsOf<{ results: unknown; golden: unknown; run_id: string | null }>(await db.execute(sql`select results, golden, run_id from seo_post_reverify where post_id = ${postId}`));
  if (!row) throw new ReverifyError("This post has no re-verification yet.", 404);
  if (row.run_id) throw new ReverifyError("A re-verification of this post is running: accept its output when it ends.", 409);
  const raw = evidenceOf(row.results);
  const results = Array.isArray(raw) ? (raw as ReverifyResult[]) : [];
  const key = goldenKey(p.data.mode, p.data.command);
  const hit = results.find((r) => r.drift && goldenKey(r.mode, r.command) === key);
  if (!hit) throw new ReverifyError("That command did not print a different output at the last check: nothing to accept.", 409);
  const golden = { ...acceptedOf(row.golden), [key]: { output: hit.output ?? "", acceptedAt: new Date().toISOString(), acceptedBy: actor.label } };
  const next: ReverifyResult[] = results.map((r) => {
    if (r !== hit) return r;
    const rest: ReverifyResult = { ...r };
    delete rest.drift;
    delete rest.driftReason;
    delete rest.output;
    return rest;
  });
  const drift = next.filter((r) => r.drift).length;
  await db.execute(sql`update seo_post_reverify set golden = ${JSON.stringify(golden)}::jsonb, results = ${JSON.stringify(next)}::jsonb, drift = ${drift}, updated_at = now() where post_id = ${postId}`);
  log.info("re-verification output accepted", { operation: "reverify", postId, mode: p.data.mode, drift });
  return { accepted: true, drift, message: "The new output is now this command's expected output; the next check compares with it." };
}
