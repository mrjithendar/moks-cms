import { sql } from "drizzle-orm";
import { type Db, getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { getPostRow, updatePost, type Actor } from "@/lib/posts";
import { DraftFlagError, isBlocking, resolveDraftFlag, type DraftFlag } from "./draft-flags";
import {
  blockStatus,
  labModeFor,
  outputBlocks,
  recordedFence,
  recordingEntry,
  recordingFor,
  recordingsOf,
  replaceBlock,
  type BlockStatus,
  type OutputBlock,
  type Recording,
} from "./output-blocks";

/**
 * The editor's actions on command output blocks (D-206, KAN-47 follow-up to D-202).
 *
 * D-202 flags an output block in an AI draft that no lab recording backs ("Unrecorded output") or that a recording does
 * not match ("Output differs"). Before this a person had to fix the text by hand and press Mark fixed. Now each block
 * has three actions, applied to the saved article (the person's save version must be current):
 *
 * - Insert recorded output: replace the block with the recording it names, or the latest recording of its command
 *   that exited 0;
 * - Record now: run the block's command in the lab (the same checks as the writer's capture_output: read-only kubectl
 *   in k3s-ro, anything else in the empty sandbox; output redacted by the agent), keep it as a recording on the draft
 *   (via "editor"), and insert it;
 * - Remove the block.
 *
 * Afterwards the block's open output flags are marked fixed in the person's name (draft-flags.ts), and a Validation
 * failed item is checked again. Nothing here runs without a person's click.
 */

export class OutputActionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type OutputAction = "insert" | "record" | "remove";

export type OutputBlockView = {
  index: number;
  lang: string;
  firstLine: string;
  command: string | null;
  status: BlockStatus;
  badLine: string | null;
  /** The recording Insert would use. */
  recording: { id: string; command: string; exitCode: number; capturedAt: string; via: string } | null;
  actions: OutputAction[];
};

type DraftRow = { id: string; document: unknown; flags: unknown };

/** The draft the editor's notes come from (handoff.ts crewNotesForPost): the latest calendar new_article/git draft. */
async function latestDraft(db: Db, postId: string): Promise<DraftRow | null> {
  const [d] = rowsOf<DraftRow>(
    await db.execute(sql`select id, document, flags from seo_drafts where article_id = ${postId} and kind in ('new_article', 'git_import') and calendar_id is not null order by created_at desc limit 1`),
  );
  return d ?? null;
}

const sourceUrls = (sources: { url: string }[] | null | undefined) => (sources ?? []).map((s) => s.url).filter(Boolean);

function view(block: OutputBlock, recordings: Recording[], urls: string[]): OutputBlockView {
  const { status, badLine } = blockStatus(block, recordings, urls);
  const rec = recordingFor(block, recordings);
  const actions: OutputAction[] = [];
  if (status === "unrecorded" || status === "differs") {
    if (rec) actions.push("insert");
    if (block.command) actions.push("record");
  }
  actions.push("remove");
  return {
    index: block.index,
    lang: block.lang,
    firstLine: block.firstLine,
    command: block.command,
    status,
    badLine,
    recording: rec ? { id: rec.id, command: rec.command, exitCode: rec.exit_code, capturedAt: rec.captured_at, via: rec.via } : null,
    actions,
  };
}

/** The output blocks of a post with an AI draft, for the editor (null: no AI draft, or no output blocks). */
export async function outputBlocksForPost(actor: Actor, postId: string): Promise<OutputBlockView[] | null> {
  const db = await getDb();
  const draft = await latestDraft(db, postId);
  if (!draft) return null;
  const row = await getPostRow(actor, postId);
  const blocks = outputBlocks(row.body ?? "");
  if (!blocks.length) return null;
  const recordings = recordingsOf(draft.document);
  return blocks.map((b) => view(b, recordings, sourceUrls(row.sources)));
}

/** The draft's open output-check errors about this block (their messages start with the block's first line). */
function openOutputFlags(flags: unknown, block: OutputBlock): DraftFlag[] {
  const list = (typeof flags === "string" ? JSON.parse(flags) : flags) as DraftFlag[] | null;
  return (Array.isArray(list) ? list : []).filter(
    (f) => f && typeof f === "object" && isBlocking(f) && /(Unrecorded output|Output differs from its recording)/.test(f.message) && f.message.startsWith(block.firstLine.slice(0, 120)),
  );
}

export type OutputActionDeps = { labRun?: (body: { mode: "sandbox" | "k3s-ro"; command: string; run_hint?: string }) => Promise<{ exit_code: number; stdout: string; stderr: string; timed_out?: boolean }>; now?: Date };

export async function applyOutputAction(
  actor: Actor,
  postId: string,
  input: { index: number; action: OutputAction; baseVersion: number; firstLine: string },
  deps: OutputActionDeps = {},
): Promise<{ version: number; resolvedFlags: number; recordingId: string | null }> {
  const db = await getDb();
  const draft = await latestDraft(db, postId);
  if (!draft) throw new OutputActionError("This post has no AI draft.", 404);
  const row = await getPostRow(actor, postId);
  if (row.version !== input.baseVersion) throw new OutputActionError("The article changed since this page loaded. Save or reload, then try again.", 409);
  const body = row.body ?? "";
  const block = outputBlocks(body)[input.index];
  // The same block the person saw: its first line is the check (the index alone could point at another one).
  if (!block || block.firstLine !== input.firstLine) throw new OutputActionError("That output block is no longer in the saved article. Reload the page.", 409);
  let recordings = recordingsOf(draft.document);
  let replacement = "";
  let recordingId: string | null = null;
  if (input.action === "insert") {
    const rec = recordingFor(block, recordings);
    if (!rec) throw new OutputActionError("No recording of this command: use Record now, or remove the block.", 409);
    replacement = recordedFence(rec, block.fence);
    recordingId = rec.id;
  } else if (input.action === "record") {
    if (!block.command) throw new OutputActionError("No command is known for this block: write it in a shell block right before the output, or remove the block.", 409);
    const run = deps.labRun ?? (await import("@/lib/seo-agent/client")).labRun;
    const mode = labModeFor(block.command);
    let result;
    try {
      result = await run({ mode, command: block.command, run_hint: "editor" });
    } catch (e) {
      throw new OutputActionError(`The lab did not run the command: ${e instanceof Error ? e.message : String(e)}`, 502);
    }
    if (result.timed_out) throw new OutputActionError("The lab did not answer in time. Try again in a minute.", 504);
    const rec = recordingEntry({ via: "editor", mode, command: block.command, exitCode: result.exit_code, stdout: result.stdout, stderr: result.stderr }, deps.now);
    recordings = [...recordings, rec];
    // Kept on the draft like the writer's recordings, so the output check and Insert find it later.
    await db.execute(sql`update seo_drafts set document = jsonb_set(coalesce(document, '{}'::jsonb), '{lab_evidence}', ${JSON.stringify(recordings)}::jsonb, true), updated_at = now() where id = ${draft.id}`);
    replacement = recordedFence(rec, block.fence);
    recordingId = rec.id;
  }
  const saved = await updatePost(actor, postId, { body: replaceBlock(body, block, replacement) }, { baseVersion: input.baseVersion, reason: `output_block_${input.action}` });
  let resolvedFlags = 0;
  for (const f of openOutputFlags(draft.flags, block)) {
    try {
      resolvedFlags += (await resolveDraftFlag(actor, postId, { message: f.message }, { db })).resolved;
    } catch (e) {
      if (!(e instanceof DraftFlagError)) throw e; // already marked fixed by an earlier match
    }
  }
  return { version: saved.version, resolvedFlags, recordingId };
}
