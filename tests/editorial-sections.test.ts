/**
 * D-346 Rewrite sections: the web app's side. An editor picks H2 sections of a written calendar draft; the SEO agent
 * rewrites only those (seo-agent/tests/test_section_rewrite.py) and this side splices each one into the post as it is
 * when the run saves, guarded by the hash the section had when it was picked.
 *
 * Mocked vs live:
 * - REAL: PGlite Postgres with every migration, the calendar, research brief and draft handoff code, the post update
 *   (revisions, versions) and the splice.
 * - MOCKED: the SEO agent (fetch stub: kickoffs are recorded, nothing runs).
 * - NOT COVERED HERE: the writer's text (seo-agent tests), the Calendar button (manual check in the browser).
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const sections = await import("@/lib/editorial/sections");
const briefs = await import("@/lib/editorial/research-briefs");
const research = await import("@/lib/editorial/research");
const callbacks = await import("@/lib/seo-agent/callbacks");
const orchestrate = await import("@/lib/seo-agent/orchestrate");
const cal = await import("@/lib/seo-intel/calendar");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const DOC = "https://cert-manager.io/docs/usage/certificate/";
const NEW_DOC = "https://cert-manager.io/docs/reference/api-docs/";
let db: Db;
let kickoffs: { path: string; body: Record<string, unknown> }[] = [];
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  kickoffs = [];
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.hostname === "litellm.test") return Response.json({ data: [] });
    kickoffs.push({ path: u.pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

const BODY = [
  "cert-manager renews a certificate before it expires, and the moment is decided by the Certificate resource.",
  "",
  "## Why rotate",
  "",
  "Short-lived certificates limit the damage of a leaked key, so a renewal that fails quietly matters.",
  "",
  "## How cert-manager renews",
  "",
  ...Array(5).fill("The controller compares the certificate's notAfter with renewBefore and issues a new CertificateRequest through the same issuer, so the Secret is replaced in place and pods that watch it reload the key."),
  "",
  "```bash",
  "## not a heading inside a fence",
  "kubectl get certificate",
  "```",
  "",
  "## Verify",
  "",
  "Check the Certificate's Ready condition and the Secret's new notAfter date.",
].join("\n");

describe("sections (pure)", () => {
  it("splits on H2s outside code fences and matches headings loosely", () => {
    const s = sections.splitSections(BODY);
    expect(s.map((x) => x.heading)).toEqual(["Why rotate", "How cert-manager renews", "Verify"]);
    expect(s.map((x) => BODY.slice(x.start, x.end) === x.text)).toEqual([true, true, true]);
    expect(sections.findSection(s, "  why ROTATE ")?.heading).toBe("Why rotate");
    expect(sections.findSection(sections.splitSections("## A\n\nx\n\n## a\n\ny"), "A")).toBeNull(); // two of them: not pickable
    expect(sections.sectionHash("x\n")).toBe(sections.sectionHash("x"));
  });

  it("replaces only the picked sections, keeps everything else byte for byte and refuses a changed one", () => {
    const s = sections.splitSections(BODY);
    const why = s[0]!;
    const verify = s[2]!;
    const out = sections.spliceSections(BODY, [
      { heading: "Why rotate", base_hash: sections.sectionHash(why.text), body_mdx: "A leaked key is only useful until the certificate expires." },
      { heading: "verify", base_hash: sections.sectionHash(verify.text), body_mdx: "Run `kubectl describe certificate`." },
    ]);
    expect(out.conflicts).toEqual([]);
    expect(out.replaced).toEqual(["Why rotate", "Verify"]); // in the order asked
    expect(out.body).toContain("## Why rotate\n\nA leaked key is only useful until the certificate expires.\n\n## How cert-manager renews");
    expect(out.body.endsWith("## Verify\n\nRun `kubectl describe certificate`.\n")).toBe(true);
    expect(out.body.slice(0, why.start)).toBe(BODY.slice(0, why.start)); // the intro
    expect(out.body).toContain(s[1]!.text); // the section nobody picked
    // Already saved (a retried save): nothing to replace and no conflict.
    const again = sections.spliceSections(out.body, [{ heading: "Why rotate", base_hash: sections.sectionHash(why.text), body_mdx: "A leaked key is only useful until the certificate expires." }]);
    expect(again).toMatchObject({ conflicts: [], replaced: [], body: out.body });
    // Changed since it was picked, or gone: a conflict, and that section is left as it is.
    const edited = BODY.replace("so a renewal that fails quietly matters", "the editor's own words");
    const c = sections.spliceSections(edited, [{ heading: "Why rotate", base_hash: sections.sectionHash(why.text), body_mdx: "New." }, { heading: "Gone", base_hash: "0".repeat(64), body_mdx: "New." }]);
    expect(c).toMatchObject({ conflicts: ["Why rotate", "Gone"], replaced: [], body: edited });
  });

  it("adds only the rewrite's new http sources and drops notes that were only about replaced text", () => {
    const cur = [{ title: "Certificate resource", url: DOC, publisher: "cert-manager" }];
    const merged = sections.mergeSources(cur, { source_references: [{ title: "dup", url: DOC }, { title: "API", url: NEW_DOC }, { title: "bad", url: "javascript:alert(1)" }, { title: "", url: "https://x.example" }] });
    expect(merged.map((s) => s.url)).toEqual([DOC, NEW_DOC]);
    expect(merged[1]!.publisher).toBe("cert-manager.io");
    const prev = [
      { code: "unsupported", severity: "warning" as const, message: "a renewal that fails quietly matters: no source" },
      { code: "unsupported", severity: "warning" as const, message: "pods that watch it reload the key: no source" },
    ];
    const fresh = [{ code: "writing:number", severity: "warning" as const, message: "new note" }];
    const kept = sections.carriedFlags(prev, fresh, ["## Why rotate\n\nShort-lived certificates limit the damage of a leaked key, so a renewal that fails quietly matters."], "new body where pods that watch it reload the key");
    expect(kept.map((f) => f.message)).toEqual(["pods that watch it reload the key: no source", "new note"]);
  });
});

// --- the whole path on a real database -----------------------------------------------------------------------------------

const topicDoc = (researchId: string) => ({
  flow: "draft_topic_flow",
  research_id: researchId,
  title: "How cert-manager renews certificates",
  seo_title: "cert-manager renew: how certificate renewal works",
  meta_description: "How cert-manager renew works: when certificates are renewed, what changed in 1.16, and how to verify a renewal in your cluster.",
  slug: "cert-manager-renew-certificates",
  focus_keyword: "cert-manager renew",
  secondary_keywords: ["certificate rotation"],
  excerpt: "When cert-manager renews a certificate, what decides the moment, and how to check that it worked.",
  body_mdx: BODY,
  og_title: "How cert-manager renews certificates",
  og_description: "When cert-manager renews a certificate and how to check that it worked in your own cluster.",
  schema_type: "BlogPosting",
  content_type: "analysis",
  category: "kubernetes",
  tags: ["cert-manager", "tls"],
  source_references: [{ title: "Certificate resource", url: DOC, publisher: "cert-manager" }],
  sources: [{ title: "Certificate resource", url: DOC, publisher: "cert-manager" }],
  topic: { original: { title: "Rotating cert-manager certificates" }, improved: { title: "How cert-manager renews certificates" } },
});

async function written() {
  const id = (await cal.createItemWithMeta({ title: "Rotating cert-manager certificates", category: "kubernetes" }, { source: "discovery", brief: {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  const [p] = rowsOf<{ body: string; version: number }>(await db.execute(sql`select body, version from post where id = ${postId}`));
  const [d] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot)
      values (${postId}, 'blog', 'new_article', 'calendar', 'generating', ${p!.version}, ${id}, ${JSON.stringify({ body: p!.body })}::jsonb) returning id`),
  );
  await db.execute(sql`update seo_drafts set thread_id = id where id = ${d!.id}`);
  await research.saveResearchSettings({ minSources: 1, minSourcesNews: null }, "admin");
  const { researchId } = await briefs.saveResearch({
    calendarId: id, runId: "run-research-1", status: "complete", topic: "Rotating cert-manager certificates", summary: "cert-manager renews certificates before they expire.",
    claims: [{ id: "c1", claim: "cert-manager renews at two thirds of the duration", evidence: "renewBefore defaults to a third", sourceIds: ["s1"], verified: true }],
    sources: [{ id: "s1", url: DOC, title: "Certificate resource", publisher: "cert-manager", kind: "official_docs", reliability: "high" }],
  });
  await callbacks.saveDraft(d!.id, { kind: "new_article", document: topicDoc(researchId!), changes: [], threadId: d!.id, researchId, flags: [{ code: "unsupported", severity: "warning", message: "a renewal that fails quietly matters: no source" }] });
  return { id, postId: postId as string, researchId: researchId! };
}

const post = async (postId: string) => rowsOf<{ body: string; version: number; title: string; sources: unknown }>(await db.execute(sql`select body, version, title, sources from post where id = ${postId}`))[0]!;
const noCheck = async (_db: Db, _id: string, _doc: Record<string, unknown>) => ({ errors: [] as string[], flags: [] });

describe("Rewrite sections on a real database", () => {
  it("lists the pickable headings, starts the writer with each section's hash and keeps the item's notes meanwhile", async () => {
    const { id, postId } = await written();
    expect((await cal.getItem(id))!.draft).toBe("ready");
    expect(await sections.sectionsOfItem(id)).toEqual({ headings: ["Why rotate", "How cert-manager renews", "Verify"], max: 5 });
    const r = await orchestrate.startSectionRewrite(id, ["verify", "Why rotate", "Verify"], ADMIN, "Make it shorter.");
    expect(r).toMatchObject({ flow: "draft_topic_flow", sections: ["Verify", "Why rotate"] });
    const k = kickoffs.at(-1)!;
    expect(k.path).toBe("/flows/draft_topic_flow/kickoff");
    const inputs = k.body.inputs as Record<string, unknown>;
    const s = sections.splitSections((await post(postId)).body);
    expect(inputs.sections).toEqual([
      { heading: "Verify", base_hash: sections.sectionHash(s[2]!.text) },
      { heading: "Why rotate", base_hash: sections.sectionHash(s[0]!.text) },
    ]);
    expect(String(inputs.feedback)).toContain("The editor asks: Make it shorter.");
    const [row] = rowsOf<{ trigger: string; status: string; flags: unknown }>(await db.execute(sql`select trigger, status, flags from seo_drafts where id = ${r.draftId}`));
    expect(row).toMatchObject({ trigger: "sections", status: "generating" });
    expect(JSON.stringify(row!.flags)).toContain("fails quietly");
    expect((await cal.getItem(id))!.draft).toBe("writing");
  });

  it("refuses items without a written draft, too many sections and a heading the post does not have", async () => {
    const empty = (await cal.createItemWithMeta({ title: "No draft yet", category: "kubernetes" }, { source: "discovery", brief: {} }))!;
    await expect(orchestrate.startSectionRewrite(empty, ["Intro"], ADMIN, null)).rejects.toMatchObject({ status: 409 });
    const { id } = await written();
    await expect(orchestrate.startSectionRewrite(id, ["a", "b", "c", "d", "e", "f"], ADMIN, null)).rejects.toMatchObject({ status: 400 });
    await expect(orchestrate.startSectionRewrite(id, ["Not a heading"], ADMIN, null)).rejects.toMatchObject({ status: 409 });
    expect(kickoffs.filter((k) => k.path.includes("draft_topic_flow"))).toEqual([]);
  });

  it("checks without writing, then splices into the post as the editor left it, and never over an edit made meanwhile", async () => {
    const { id, postId, researchId } = await written();
    const r = await orchestrate.startSectionRewrite(id, ["Why rotate", "Verify"], ADMIN, null);
    const targets = (kickoffs.at(-1)!.body.inputs as { sections: { heading: string; base_hash: string }[] }).sections;
    const body = (b: Record<string, unknown> = {}) => ({
      draftId: r.draftId, runId: "run-sections-1", researchId, dryRun: false,
      sections: [
        { ...targets[0]!, body_mdx: "A leaked key is only useful until the certificate expires." },
        { ...targets[1]!, body_mdx: "Run `kubectl describe certificate` and read its Ready condition." },
      ],
      document: { source_references: [{ title: "API reference", url: NEW_DOC, publisher: "cert-manager" }] },
      ...b,
    });
    const before = await post(postId);
    // The dry run checks the whole article with the sections in it and writes nothing.
    const validate = vi.fn(noCheck);
    expect(await callbacks.calendarSections(id, body({ dryRun: true }))).toMatchObject({ ok: false, dryRun: true });
    expect(await sections.sectionsCallback(id, body({ dryRun: true }), { validate })).toMatchObject({ ok: false, dryRun: true, errors: [], conflicts: [] });
    expect(String(validate.mock.calls[0]![2].body_mdx)).toContain("A leaked key is only useful");
    expect(validate.mock.calls[0]![2].title).toBe(before.title); // the post's own title, not the writer's
    expect((await post(postId)).version).toBe(before.version);
    // The whole article failing its checks writes nothing either.
    expect(await sections.sectionsCallback(id, body(), { validate: async () => ({ errors: ["body: too short"], flags: [] }) })).toMatchObject({ ok: false, errors: ["body: too short"] });
    expect((await post(postId)).version).toBe(before.version);

    // The editor changes "Verify" by hand while the writer works: that section is a conflict and nothing is written.
    const edited = before.body.replace("Check the Certificate's Ready condition", "The editor's own check");
    await db.execute(sql`update post set body = ${edited} where id = ${postId}`);
    expect(await sections.sectionsCallback(id, body(), { validate: noCheck })).toEqual({ ok: false, errors: [], flags: [], conflicts: ["Verify"] });
    expect((await post(postId)).body).toBe(edited);

    // Undone: both sections go in, everything else stays, the post gets a new version and the run's draft row closes.
    await db.execute(sql`update post set body = ${before.body} where id = ${postId}`);
    const saved = await sections.sectionsCallback(id, body(), { validate: async () => ({ errors: [], flags: [{ code: "writing:number", severity: "warning", message: "new note" }] }) });
    expect(saved).toMatchObject({ ok: true, replaced: ["Why rotate", "Verify"] });
    const after = await post(postId);
    expect(after.version).toBe(before.version + 1);
    expect(after.body).toContain("## Why rotate\n\nA leaked key is only useful until the certificate expires.\n");
    expect(after.body).toContain(sections.splitSections(before.body)[1]!.text); // the section nobody picked
    expect(after.body.split("\n")[0]).toBe(before.body.split("\n")[0]); // the intro
    expect(JSON.stringify(after.sources)).toContain(NEW_DOC);
    const [row] = rowsOf<{ status: string; flags: { message: string }[] }>(await db.execute(sql`select status, flags from seo_drafts where id = ${r.draftId}`));
    expect(row!.status).toBe("superseded");
    expect(row!.flags.map((f) => f.message)).toEqual(["new note"]); // the old note was only about the replaced text
    expect((await cal.getItem(id))!.draft).toBe("ready");
    // A retried save after it landed changes nothing.
    expect(await sections.sectionsCallback(id, body(), { validate: noCheck })).toMatchObject({ ok: true, replaced: [] });
    expect((await post(postId)).version).toBe(after.version);
  });

  it("a failed rewrite leaves the item's pipeline where it was", async () => {
    const { id } = await written();
    const [before] = rowsOf<{ pipeline_state: string | null; pipeline_note: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`));
    const r = await orchestrate.startSectionRewrite(id, ["Verify"], ADMIN, null);
    await callbacks.setDraftStatus(r.draftId, { status: "generation_failed", reason: "The sections were not saved" });
    const [after] = rowsOf<{ pipeline_state: string | null; pipeline_note: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`));
    expect(after).toEqual(before);
  });

  it("refuses a body that is not a section rewrite of this item", async () => {
    const { id } = await written();
    await expect(sections.sectionsCallback(id, { draftId: "nope" })).rejects.toMatchObject({ status: 400 });
    const [cal2] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_drafts where calendar_id = ${id} limit 1`));
    await expect(sections.sectionsCallback(id, { draftId: cal2!.id, sections: [{ heading: "Verify", base_hash: "0".repeat(64), body_mdx: "x" }] })).rejects.toMatchObject({ status: 400 });
  });
});

describe("the item's writing format (D-346)", () => {
  it("takes one of the formats the writer knows, or empty for automatic, and passes it to the writer's brief", async () => {
    const writing = await import("@/lib/editorial/writing");
    expect(writing.WRITING_FORMATS.map((f) => f.key)).toEqual(["tutorial", "architecture", "troubleshooting", "comparison", "case_study", "news_analysis", "deep_dive", "benchmark", "opinion", "release"]);
    expect(cal.briefPatch.parse({ format: "troubleshooting" })).toEqual({ format: "troubleshooting" });
    expect(cal.briefPatch.parse({ format: "" })).toEqual({ format: "" });
    expect(() => cal.briefPatch.parse({ format: "listicle" })).toThrow();
    const id = (await cal.createItemWithMeta({ title: "Why pods restart in a loop", category: "kubernetes" }, { source: "manual", brief: { format: "troubleshooting" } }))!;
    expect(await callbacks.calendarBrief(id)).toMatchObject({ format: "troubleshooting" });
  });
});
