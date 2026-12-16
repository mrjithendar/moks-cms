import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const xp = await import("@/lib/editorial/author-experience");
const claims = await import("@/lib/editorial/quality/claims");
const { evidenceOf, gatherFacts } = await import("@/lib/editorial/quality/facts");
const service = await import("@/lib/editorial/quality/service");
const review = await import("@/lib/editorial/quality/claim-review");
const cal = await import("@/lib/seo-intel/calendar");
const { calendarBrief } = await import("@/lib/seo-agent/callbacks");
const { siteStyleGuide, styleGuideSource } = await import("@/lib/seo-intel/site-style-guide");
const { STYLE_GUIDE } = await import("@/lib/seo-intel/style-guide");
const { DEFAULT_QUALITY_SETTINGS } = await import("@/lib/editorial/quality/settings");

type Experience = import("@/lib/editorial/author-experience").AuthorExperience;
type Ctx = import("@/lib/editorial/quality/claims").ClaimContext;

/**
 * KAN-168 (D-388): approved experiences. In an article the crew writes, a first-person claim ("we ran this in
 * production") is supported only by a matching active approved experience of the item's author, a Lab recording or
 * the author's notes; an experience at another company, a revoked one or an expired one supports nothing.
 */

const NOW = new Date("2026-12-16T08:00:00Z");
const exp = (over: Partial<Experience> = {}): Experience => ({
  id: "11111111-1111-4111-8111-111111111111",
  authorId: "author",
  statement: "We ran Kafka on EKS in production at Acme for two years.",
  scope: "Acme Corp, platform team",
  topics: ["kafka"],
  happenedOn: "2024-01-01",
  expiresAt: null,
  approvedBy: "author",
  approvedAt: new Date("2026-01-01T00:00:00Z"),
  revokedBy: null,
  revokedAt: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  ...over,
});
const ctx = (over: Partial<Ctx> = {}): Ctx => ({ aiDrafted: true, evidence: [], unverified: [], reviews: {}, ...over });
const CLAIM = "We ran Kafka on EKS in production at Acme for two years.";
const ARTICLE = "Running Kafka on EKS: what we learned";

describe("which experiences count", () => {
  it("only an approved, unrevoked, unexpired experience is active", () => {
    expect(xp.experienceState(exp(), NOW)).toBe("active");
    expect(xp.experienceState(exp({ approvedAt: null }), NOW)).toBe("pending");
    expect(xp.experienceState(exp({ revokedAt: new Date("2026-06-01T00:00:00Z") }), NOW)).toBe("revoked");
    expect(xp.experienceState(exp({ expiresAt: new Date("2026-12-01T00:00:00Z") }), NOW)).toBe("expired");
    expect(xp.experienceState(exp({ expiresAt: new Date("2027-12-01T00:00:00Z") }), NOW)).toBe("active");
  });

  it("an article gets the experiences whose topics (or, without topics, two words) it is about", () => {
    const kafka = exp({ id: "k" });
    const terraform = exp({ id: "t", statement: "I maintained the Terraform modules for 40 AWS accounts.", topics: ["terraform"] });
    const noTopics = exp({ id: "n", statement: "I migrated Kafka consumers on EKS to KEDA autoscaling.", topics: [] });
    const expired = exp({ id: "x", expiresAt: new Date("2026-01-02T00:00:00Z") });
    const got = xp.relevantExperiences([terraform, kafka, noTopics, expired], ARTICLE, NOW).map((e) => e.id);
    expect(got).toEqual(["k", "n"]);
    expect(xp.relevantExperiences([kafka], "Terraform state locking explained", NOW)).toEqual([]);
    expect(xp.relevantExperiences(Array.from({ length: 30 }, (_, i) => exp({ id: String(i) })), ARTICLE, NOW)).toHaveLength(xp.MAX_RELEVANT);
  });

  it("reads where a claim says something happened", () => {
    expect(xp.organisationsNamed("At S&P Global we ran EKS.")).toEqual(["S&P Global"]);
    expect(xp.organisationsNamed("We ran it in production at Contoso Ltd for a year.")).toEqual(["Contoso Ltd"]);
    expect(xp.organisationsNamed("We ran it at scale for Kubernetes users.")).toEqual([]);
    expect(xp.organisationsNamed("We shipped it at The start of the year.")).toEqual([]);
  });

  it("an experience at one organisation is no evidence for a claim about another", () => {
    const item = xp.experienceEvidence(exp());
    expect(item).toMatchObject({ kind: "author_notes", ref: `experience:${exp().id}`, scope: "Acme Corp, platform team" });
    expect(xp.scopeConflict(CLAIM, item)).toBe(false);
    expect(xp.scopeConflict("We ran Kafka on EKS in production at Globex for two years.", item)).toBe(true);
    expect(xp.scopeConflict("We ran Kafka on EKS in production for two years.", item)).toBe(false);
    // Only experiences carry a scope: the author's free-text notes never conflict.
    expect(xp.scopeConflict("We ran it at Globex.", { text: "notes" })).toBe(false);
  });
});

describe("a crew draft's first-hand claim (acceptance: blocking unless an approved experience matches)", () => {
  it("is unsupported and blocks with no experience on record", () => {
    const [c] = claims.evaluateClaims(CLAIM, ctx());
    expect(c).toMatchObject({ kinds: expect.arrayContaining(["first_hand"]), verdict: "unsupported", method: "no_lab_or_notes", blocking: true });
  });

  it("is supported by a matching approved experience", () => {
    const { evidence } = evidenceOf({ research: null, document: null, brief: null, experiences: [exp()] });
    const [c] = claims.evaluateClaims(CLAIM, ctx({ evidence }));
    expect(c).toMatchObject({ verdict: "supported", blocking: false, evidenceRef: `experience:${exp().id}` });
  });

  it("still blocks when the experience happened at another company", () => {
    const { evidence } = evidenceOf({ research: null, document: null, brief: null, experiences: [exp({ scope: "Initech", statement: "We ran Kafka on EKS in production for two years." })] });
    const [c] = claims.evaluateClaims(CLAIM, ctx({ evidence }));
    expect(c).toMatchObject({ verdict: "unsupported", blocking: true });
  });

  it("still blocks when the only experience has expired or was revoked (never offered as evidence)", () => {
    for (const e of [exp({ expiresAt: new Date("2026-06-01T00:00:00Z") }), exp({ revokedAt: new Date("2026-06-01T00:00:00Z") })]) {
      const { evidence } = evidenceOf({ research: null, document: null, brief: null, experiences: xp.relevantExperiences([e], ARTICLE, NOW) });
      expect(evidence).toEqual([]);
      expect(claims.evaluateClaims(CLAIM, ctx({ evidence }))[0]).toMatchObject({ verdict: "unsupported", blocking: true });
    }
  });

  it("an experience that says something else does not support the claim", () => {
    const { evidence } = evidenceOf({ research: null, document: null, brief: null, experiences: [exp({ statement: "I wrote the Terraform modules for our VPCs at Acme.", topics: ["terraform"] })] });
    expect(claims.evaluateClaims(CLAIM, ctx({ evidence }))[0]).toMatchObject({ verdict: "unsupported", blocking: true });
  });
});

describe("input a person types", () => {
  it("is checked with sentences that say what to fix", () => {
    expect(xp.parseExperienceInput({ statement: "  We ran   Kafka on EKS in production.  ", scope: "Acme", topics: "Kafka, EKS, kafka", happenedOn: "2024-03-01", expiresAt: "2027-12-31" }, NOW)).toEqual({
      statement: "We ran Kafka on EKS in production.",
      scope: "Acme",
      topics: ["kafka", "eks"],
      happenedOn: "2024-03-01",
      expiresAt: "2027-12-31",
    });
    expect(() => xp.parseExperienceInput({ statement: "short" }, NOW)).toThrow(/at least 10/);
    expect(() => xp.parseExperienceInput({ statement: "We ran Kafka in production.", happenedOn: "2030-01-01" }, NOW)).toThrow(/future/);
    expect(() => xp.parseExperienceInput({ statement: "We ran Kafka in production.", expiresAt: "2026-01-01" }, NOW)).toThrow(/future date/);
    expect(() => xp.parseExperienceInput({ statement: "We ran Kafka in production.", happenedOn: "yesterday" }, NOW)).toThrow(/YYYY-MM-DD/);
  });
});

// --- database ----------------------------------------------------------------------------------------------------------

const AUTHOR = { id: "author", role: "author" as const, label: "author@example.com" };
const OTHER = { id: "other", role: "author" as const, label: "other@example.com" };
const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const env = { ...process.env };
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  for (const u of [ADMIN, AUTHOR, OTHER]) await db.insert(schema.user).values({ id: u.id, name: u.id, email: u.label, role: u.role });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  await db.insert(schema.authorProfile).values({ userId: "author", slug: "author", displayName: "Author", expertise: ["kafka", "eks"], writingPreferences: "Plain words, no hype." });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } }));
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

/** A crew draft by `author` whose body states one first-hand claim. */
async function crewDraft(claim = CLAIM) {
  const id = (await cal.createItemWithMeta({ title: ARTICLE, category: "kubernetes", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: { targetKeyword: "kafka on eks" }, ownerId: "author" }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`update post set body = ${`Kafka on EKS needs care.\n\n## Results\n\n${claim}`} where id = ${postId}`);
  const [p] = rowsOf<{ version: number }>(await db.execute(sql`select version from post where id = ${postId}`));
  await db.execute(sql`
    insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot, flags, document)
    values (${postId}, 'blog', 'new_article', 'calendar', 'applied', ${p!.version}, ${id}, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb)`);
  return { id, postId: postId as string };
}

const input = (over: Partial<import("@/lib/editorial/author-experience").ExperienceInput> = {}) => ({ statement: CLAIM, scope: "Acme Corp", topics: ["kafka"], happenedOn: "2024-01-01", expiresAt: null, ...over });

describe("approving experiences", () => {
  it("only the author or an admin may add or revoke one, and every change is audited", async () => {
    await expect(xp.addExperience(db, OTHER, "author", input())).rejects.toMatchObject({ status: 403 });
    const own = await xp.addExperience(db, AUTHOR, "author", input());
    const byAdmin = await xp.addExperience(db, ADMIN, "author", input({ statement: "I ran the Kafka upgrade from 3.6 to 3.7 at Acme." }));
    const list = await xp.listExperiences(db, "author");
    expect(list.map((e) => [e.id, e.approvedBy])).toEqual(expect.arrayContaining([[own, "author"], [byAdmin, "admin"]]));
    await expect(xp.revokeExperience(db, OTHER, own)).rejects.toMatchObject({ status: 403 });
    expect(await xp.revokeExperience(db, AUTHOR, own)).toBe(true);
    expect(await xp.revokeExperience(db, ADMIN, own)).toBe(false); // already revoked: idempotent
    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'author_experience.%'`)).map((r) => r.action).sort();
    expect(audits).toEqual(["author_experience.approve", "author_experience.approve", "author_experience.revoke"]);
    const [row] = await db.select().from(schema.authorExperience).where(sql`id = ${own}`);
    expect(row).toMatchObject({ revokedBy: "author" });
  });
});

describe("the draft flow with experiences (integration)", () => {
  it("the writer's brief carries the author's relevant experiences, expertise and preferences", async () => {
    const { id } = await crewDraft();
    await xp.addExperience(db, AUTHOR, "author", input());
    await xp.addExperience(db, AUTHOR, "author", input({ statement: "I maintained the Terraform modules for 40 AWS accounts.", topics: ["terraform"] }));
    const gone = await xp.addExperience(db, AUTHOR, "author", input({ statement: "We ran Kafka Connect on EKS at Acme for a year." }));
    await xp.revokeExperience(db, AUTHOR, gone);
    const brief = await calendarBrief(id);
    expect(brief.approvedExperiences.map((e) => e.statement)).toEqual([CLAIM]);
    expect(brief.authorProfile).toEqual({ expertise: ["kafka", "eks"], writingPreferences: "Plain words, no hype." });
    expect(typeof brief.styleGuide).toBe("string");
  });

  it("a quality run treats the first-hand claim as supported only while a matching experience is approved", async () => {
    const { id, postId } = await crewDraft();
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    expect((await review.listClaims(id, {}, db)).claims[0]).toMatchObject({ verdict: "unsupported", blocking: true });

    const e = await xp.addExperience(db, AUTHOR, "author", input());
    const facts = (await gatherFacts(db, { calendarId: id, postId }, DEFAULT_QUALITY_SETTINGS))!;
    expect(facts.facts.claimContext?.evidence.map((x) => x.ref)).toContain(`experience:${e}`);
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    expect((await review.listClaims(id, {}, db)).claims[0]).toMatchObject({ verdict: "supported", blocking: false, evidenceRef: `experience:${e}` });
    expect(await xp.firstHandClaimSupport(db)).toMatchObject({ experience: 1, none: 0 });

    await xp.revokeExperience(db, AUTHOR, e);
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    expect((await review.listClaims(id, {}, db)).claims[0]).toMatchObject({ verdict: "unsupported", blocking: true });
  });

  it("an experience of another author does not count for this item", async () => {
    const { id, postId } = await crewDraft();
    await db.insert(schema.authorProfile).values({ userId: "other", slug: "other", displayName: "Other" });
    await xp.addExperience(db, OTHER, "other", input());
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    expect((await review.listClaims(id, {}, db)).claims[0]).toMatchObject({ verdict: "unsupported", blocking: true });
  });
});

describe("the style guide comes from the site's files (acceptance: differs per site via config)", () => {
  it("reads config/style-guide.md of the site folder, and falls back to the built-in guide without one", () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), "site-a-"));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), "site-b-"));
    fs.mkdirSync(path.join(a, "config"));
    fs.writeFileSync(path.join(a, "config", "style-guide.md"), "# Site A\nWrite in British English.\n");
    process.env.SITE_CONFIG_DIR = a;
    expect(siteStyleGuide()).toBe("# Site A\nWrite in British English.\n");
    expect(styleGuideSource()).toBe("site");
    process.env.SITE_CONFIG_DIR = b;
    expect(siteStyleGuide()).toBe(STYLE_GUIDE);
    expect(styleGuideSource()).toBe("fallback");
  });
});
