import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const ob = await import("@/lib/editorial/output-blocks");

const rec = (over: Partial<import("@/lib/editorial/output-blocks").Recording> = {}) => ({
  id: "ev_aaaaaaaaaaaa",
  via: "capture_output",
  mode: "k3s-ro",
  command: "kubectl -n runners get pods",
  exit_code: 0,
  stdout: "NAME          READY   STATUS\nrunner-abc    1/1     Running\nrunner-def    1/1     Running\n",
  stderr: "",
  captured_at: "2026-12-13T10:00:00+00:00",
  run_id: null,
  ...over,
});

describe("output blocks (the same rules as seo-agent evidence.py)", () => {
  it("finds output by language, by evidence, by prompt and right after a shell block; never a verify block", () => {
    const body = [
      "```bash",
      "kubectl -n runners get pods",
      "```",
      "",
      "```",
      "NAME   READY",
      "```",
      "",
      '```output evidence="ev_x"',
      "a",
      "```",
      "",
      "```console",
      "$ echo hi",
      "hi",
      "```",
      "",
      '```bash verify="sandbox"',
      "$ echo skipped",
      "skipped",
      "```",
      "",
      "```bash",
      "# only a command",
      "ls",
      "```",
    ].join("\n");
    const blocks = ob.outputBlocks(body);
    expect(blocks.map((b) => [b.lang, b.firstLine, b.command, b.evidence])).toEqual([
      ["", "NAME   READY", "kubectl -n runners get pods", ""],
      ["output", "a", null, "ev_x"],
      ["console", "$ echo hi", "echo hi", ""],
    ]);
    expect(body.slice(blocks[0]!.start, blocks[0]!.end)).toBe("```\nNAME   READY\n```");
  });

  it("a block matches its recording with lines left out, never with a line added or changed", () => {
    expect(ob.matchesRecording("NAME          READY   STATUS\n...\nrunner-def    1/1     Running", rec())).toBeNull();
    expect(ob.matchesRecording("$ kubectl -n runners get pods\nrunner-abc    1/1     Running", rec())).toBeNull();
    expect(ob.matchesRecording("runner-abc    1/1     Running\nrunner-xyz    1/1     Running", rec())).toBe("runner-xyz    1/1     Running");
    expect(ob.matchesRecording("runner-def    1/1     Running\nrunner-abc    1/1     Running", rec())).toBe("runner-abc    1/1     Running"); // order counts
  });

  it("status: recorded, quoted from a cited source, unrecorded, differs", () => {
    const [named, quoted, none] = ob.outputBlocks(
      '```output evidence="ev_aaaaaaaaaaaa"\nrunner-zzz    1/1     Running\n```\n\n```output source="https://kubernetes.io/docs/x/"\nfoo\n```\n\n```output\nbar\n```',
    );
    expect(ob.blockStatus(named!, [rec()], [])).toEqual({ status: "differs", badLine: "runner-zzz    1/1     Running" });
    expect(ob.blockStatus(named!, [rec({ stdout: "runner-zzz    1/1     Running" })], [])).toEqual({ status: "recorded", badLine: null });
    expect(ob.blockStatus(quoted!, [], ["https://kubernetes.io/docs/x"]).status).toBe("quoted");
    expect(ob.blockStatus(none!, [rec()], []).status).toBe("unrecorded");
  });

  it("recordingFor: the named recording, else the latest successful run of the same command", () => {
    const [b] = ob.outputBlocks("```bash\nkubectl  -n runners get pods\n```\n```\nNAME\n```");
    const failed = rec({ id: "ev_failed00000", exit_code: 1 });
    const older = rec({ id: "ev_older000000" });
    const newer = rec({ id: "ev_newer000000" });
    expect(ob.recordingFor(b!, [older, newer, failed])?.id).toBe("ev_newer000000");
    expect(ob.recordingFor(b!, [failed])).toBeNull();
  });

  it("recordedFence, replaceBlock and recordingEntry (evidence.py's id)", () => {
    const r = rec();
    expect(ob.recordedFence(r)).toBe(`\`\`\`output evidence="ev_aaaaaaaaaaaa"\nNAME          READY   STATUS\nrunner-abc    1/1     Running\nrunner-def    1/1     Running\n\`\`\``);
    expect(ob.recordedFence(rec({ stdout: "has ``` inside" }))).toMatch(/^````output/);
    const body = "Intro.\n\n```output\nold\n```\n\nAfter.";
    const [b] = ob.outputBlocks(body);
    expect(ob.replaceBlock(body, b!, "NEW")).toBe("Intro.\n\nNEW\n\nAfter.");
    expect(ob.replaceBlock(body, b!, "")).toBe("Intro.\n\nAfter.");
    const e = ob.recordingEntry({ via: "editor", mode: "sandbox", command: "echo hi", exitCode: 0, stdout: "hi\n", stderr: "" }, new Date("2026-12-13T10:00:00.123Z"));
    expect(e).toMatchObject({ via: "editor", captured_at: "2026-12-13T10:00:00+00:00", exit_code: 0 });
    expect(e.id).toMatch(/^ev_[0-9a-f]{12}$/);
    expect(ob.labModeFor("kubectl get ns")).toBe("k3s-ro");
    expect(ob.labModeFor("echo kubectl")).toBe("sandbox");
  });
});

describe("editor actions on output blocks (D-206)", () => {
  const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
  let db: Db;
  let postId: string;
  let draftId: string;
  let calendarId: string;
  const body = [
    "## Runners",
    "",
    "```bash",
    "kubectl -n runners get pods",
    "```",
    "",
    "```",
    "NAME          READY   STATUS",
    "runner-invented 1/1   Running",
    "```",
    "",
    "## Hello",
    "",
    "```bash",
    "echo hello",
    "```",
    "",
    "```text",
    "hallo",
    "```",
    "",
    "The end.",
  ].join("\n");
  const flagMsg = (first: string, reason: string) => `${first}: ${reason}`;

  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
    await (await import("@/lib/seo-intel/settings")).saveSeoSettings(settingsInput(), "admin");
    const [p] = await db
      .insert(schema.post)
      .values({ collection: "blog", slug: "runners", title: "Runners on k3s", description: "How the runners run on the cluster, with the commands to check them.", body, category: "kubernetes", tags: [], contentType: "tutorial", status: "draft", authorId: "admin" })
      .returning();
    postId = p!.id;
    calendarId = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind, brief, post_id) values ('fp-runners', 'Runners on k3s', 'in_review', 'editorial', '{}'::jsonb, ${postId}) returning id`))[0]!.id;
    const flags = [
      { code: "needs_fact_check", severity: "error", message: flagMsg("NAME          READY   STATUS", "Unrecorded output: it names no recording. Output may only be copied from a lab recording (D-202).") },
      { code: "needs_fact_check", severity: "error", message: flagMsg("hallo", "Unrecorded output: it names no recording. Output may only be copied from a lab recording (D-202).") },
      { code: "needs_fact_check", severity: "error", message: "Some other claim: not supported by the sources." },
    ];
    const document = { lab_evidence: [rec()] };
    draftId = rowsOf<{ id: string }>(
      await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, changes, trigger, kind, calendar_id, flags, document)
        values (${postId}, 'blog', 'superseded', 1, '{}'::jsonb, '[]'::jsonb, 'calendar', 'new_article', ${calendarId}, ${JSON.stringify(flags)}::jsonb, ${JSON.stringify(document)}::jsonb) returning id`),
    )[0]!.id;
  });
  afterEach(() => setDbForTests(undefined));

  const post = async () => (await db.select().from(schema.post).where(eq(schema.post.id, postId)))[0]!;
  const draft = async () => rowsOf<{ flags: { message: string; resolved?: { label: string } }[]; document: { lab_evidence: { id: string; via: string }[] } }>(await db.execute(sql`select flags, document from seo_drafts where id = ${draftId}`))[0]!;

  it("lists the blocks with their status and what can be done", async () => {
    const { outputBlocksForPost } = await import("@/lib/editorial/output-actions");
    const blocks = await outputBlocksForPost(admin, postId);
    expect(blocks).toEqual([
      expect.objectContaining({ index: 0, status: "unrecorded", command: "kubectl -n runners get pods", recording: expect.objectContaining({ id: "ev_aaaaaaaaaaaa" }), actions: ["insert", "record", "remove"] }),
      expect.objectContaining({ index: 1, status: "unrecorded", command: "echo hello", recording: null, actions: ["record", "remove"] }),
    ]);
  });

  it("Insert recorded output replaces the block, saves a new version and marks only its note fixed", async () => {
    const { applyOutputAction } = await import("@/lib/editorial/output-actions");
    const before = await post();
    const out = await applyOutputAction(admin, postId, { index: 0, action: "insert", baseVersion: before.version, firstLine: "NAME          READY   STATUS" });
    expect(out).toMatchObject({ version: before.version + 1, resolvedFlags: 1, recordingId: "ev_aaaaaaaaaaaa" });
    const after = await post();
    expect(after.body).toContain('```output evidence="ev_aaaaaaaaaaaa"\nNAME          READY   STATUS\nrunner-abc    1/1     Running');
    expect(after.body).not.toContain("runner-invented");
    const flags = (await draft()).flags;
    expect(flags.map((f) => Boolean(f.resolved))).toEqual([true, false, false]);
    // The block now passes the same check the agent runs.
    const { outputBlocksForPost } = await import("@/lib/editorial/output-actions");
    expect((await outputBlocksForPost(admin, postId))![0]).toMatchObject({ status: "recorded", actions: ["remove"] });
  });

  it("Record now runs the command in the lab, keeps the recording on the draft and inserts it", async () => {
    const { applyOutputAction } = await import("@/lib/editorial/output-actions");
    const labRun = vi.fn(async () => ({ exit_code: 0, stdout: "hello\n", stderr: "" }));
    const v = (await post()).version;
    const out = await applyOutputAction(admin, postId, { index: 1, action: "record", baseVersion: v, firstLine: "hallo" }, { labRun });
    expect(labRun).toHaveBeenCalledWith({ mode: "sandbox", command: "echo hello", run_hint: "editor" });
    const d = await draft();
    expect(d.document.lab_evidence.map((r) => r.via)).toEqual(["capture_output", "editor"]);
    expect(d.document.lab_evidence[1]!.id).toBe(out.recordingId);
    expect((await post()).body).toContain(`\`\`\`output evidence="${out.recordingId}"\nhello\n\`\`\``);
    expect(d.flags.map((f) => Boolean(f.resolved))).toEqual([false, true, false]);
  });

  it("Remove block deletes it; a stale version or a moved block is refused; a lab timeout changes nothing", async () => {
    const { applyOutputAction } = await import("@/lib/editorial/output-actions");
    const v = (await post()).version;
    await expect(applyOutputAction(admin, postId, { index: 0, action: "remove", baseVersion: v - 1 || 99, firstLine: "NAME          READY   STATUS" })).rejects.toMatchObject({ status: 409 });
    await expect(applyOutputAction(admin, postId, { index: 0, action: "remove", baseVersion: v, firstLine: "hallo" })).rejects.toMatchObject({ status: 409 });
    await expect(
      applyOutputAction(admin, postId, { index: 1, action: "record", baseVersion: v, firstLine: "hallo" }, { labRun: async () => ({ exit_code: 124, stdout: "", stderr: "timed out", timed_out: true }) }),
    ).rejects.toMatchObject({ status: 504 });
    expect((await post()).version).toBe(v);
    await applyOutputAction(admin, postId, { index: 0, action: "remove", baseVersion: v, firstLine: "NAME          READY   STATUS" });
    const b = (await post()).body;
    expect(b).not.toContain("runner-invented");
    expect(b).toContain("```bash\nkubectl -n runners get pods\n```\n\n## Hello");
  });
});
