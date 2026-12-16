import { sql } from "drizzle-orm";
import sharp from "sharp";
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

const cal = await import("@/lib/seo-intel/calendar");
const handoff = await import("@/lib/seo-intel/handoff");
const orch = await import("@/lib/seo-agent/orchestrate");
const newsCb = await import("@/lib/news/callbacks");
const mediaJobs = await import("@/lib/media-gen/jobs");
const mediaService = await import("@/lib/media-gen/service");
const { clearCapabilitiesCache } = await import("@/lib/media-gen/capabilities");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };

let db: Db;
const env = { ...process.env };
let agentCalls: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(async () => {
  db = await freshDb();
  clearCapabilitiesCache();
  agentCalls = [];
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  process.env.LITELLM_BASE_URL = "http://litellm.test:4000/v1";
  process.env.LITELLM_API_KEY = "sk-test-virtual-key-0123456789";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.hostname === "litellm.test" && u.pathname.endsWith("/model/info")) {
      return Response.json({
        data: [
          {
            model_name: "moks-cms-image",
            model_info: {
              mode: "image_generation",
              supported_endpoints: ["/v1/images/generations"],
              media_controls: { sizes: ["1024x1024", "1536x1024"], quality: ["low", "high"], background: true, max_n: 2 },
            },
            litellm_params: { model: "openai/gpt-image-1" },
          },
        ],
      });
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    agentCalls.push({ path: u.pathname, body });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), {
      status: 202,
      headers: { "Content-Type": "application/json" },
    });
  });
});

afterEach(() => {
  setDbForTests(undefined);
  clearCapabilitiesCache();
  process.env = { ...env };
  vi.unstubAllGlobals();
});

describe("unified News -> Editorial Calendar -> Draft -> Featured Image (publishing follows the policy, D-148)", () => {
  it("a news story becomes a topic: validated, then ranked and dated by schedule_topic_flow, which starts its research (D-353)", async () => {
    const now = new Date("2027-06-15T04:30:00Z"); // 10:00 IST; no limits set → the earliest slot after the 2-minute lead
    const res = await newsCb.newsScheduleToCalendar(
      {
        jobId: "44444444-4444-4444-8444-444444444444",
        jobName: "Cloud native daily",
        runId: "run-123",
        clusterIds: ["cluster-1"],
        mode: "single",
        output: "news",
        title: "Kubernetes 1.35 stabilizes in-place pod resource resize",
        summary: "What cluster operators should check before enabling in-place resize.",
        category: "kubernetes",
        tags: ["kubernetes", "releases"],
        sources: [{ title: "Kubernetes Blog", url: "https://kubernetes.io/blog/k8s-1-35", publisher: "kubernetes.io" }],
        score: 0.88,
        publishDelayMinutes: 30,
      },
      now,
    );
    // Nothing is dated or drafted yet: the story waits for validation like any discovered topic.
    expect(res).toMatchObject({ existing: false, outcome: "validating", calendarId: null, targetDate: null, runId: null });
    expect(agentCalls.some((c) => c.path === "/flows/validate_calendar_topic_flow/kickoff")).toBe(true);
    expect(agentCalls.some((c) => c.path === "/flows/content_research_agent_flow/kickoff")).toBe(false);

    // Validated (the strategist's verdict is stored by validationResultCallback; here directly), it is ranked with the others.
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid', validation_score = 0.8 where id = ${res.candidateId}`);
    const flows = await import("@/lib/editorial/topic-flows");
    const listed = await flows.scheduleCandidatesCallback({ runId: "sched-1" }, now);
    const topic = listed.topics.find((t) => t.id === res.candidateId)!;
    expect(topic).toMatchObject({ timeSensitive: true, sourceKinds: ["news"] });
    expect(topic.signals).toMatchObject({ news_source_count: 1 });

    const committed = await flows.scheduleCommitCallback(
      { runId: "sched-1", method: "weights-v1", ranked: [{ candidateId: res.candidateId!, score: 0.8, factors: {}, contributions: {}, explanation: "Top of this run." }], selected: [res.candidateId!] },
      now,
    );
    expect(committed.scheduled).toHaveLength(1);
    const item = await cal.getItem(committed.scheduled[0]!.calendarId);
    expect(item).toMatchObject({ title: "Kubernetes 1.35 stabilizes in-place pod resource resize", phase: "scheduled", pipelineState: "article_research" });
    expect(item!.brief).toMatchObject({ collection: "news" });
    expect(item!.brief.autoPublish).toBeUndefined();
    expect((item!.brief.sources as { url: string }[]).map((s) => s.url)).toContain("https://kubernetes.io/blog/k8s-1-35");
    const [post] = rowsOf<{ collection: string; status: string }>(await db.execute(sql`select collection, status from post where id = ${item!.postId}`));
    expect(post).toEqual({ collection: "news", status: "draft" });
    expect(agentCalls.some((c) => c.path === "/flows/content_research_agent_flow/kickoff")).toBe(true);
  });

  it("hands off a news calendar draft and triggers image_generation_flow; scheduling is left to the publishing policy", async () => {
    const calId = (await cal.createItemWithMeta(
      {
        title: "Cilium 1.18 adds native eBPF gateway diagnostics",
        category: "kubernetes",
        targetDate: "2027-07-01",
        targetTime: "11:00",
      },
      {
        source: "news",
        brief: {
          collection: "news",
          sources: [{ title: "Cilium Release", url: "https://cilium.io/blog/1-18", publisher: "cilium.io" }],
        },
      },
    ))!;
    const draftPost = await cal.createDraftFromItem(calId, ADMIN);
    const [pRow] = rowsOf<{ body: string; version: number }>(
      await db.execute(sql`select body, version from post where id = ${draftPost.postId}`),
    );

    const [dRow] = rowsOf<{ id: string }>(
      await db.execute(sql`
        insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, document, base_snapshot, flags)
        values (
          ${draftPost.postId},
          'news',
          'new_article',
          'manual',
          'ready_for_review',
          ${Number(pRow!.version)},
          ${calId}::uuid,
          ${JSON.stringify({
            title: "Cilium 1.18 adds native eBPF gateway diagnostics",
            meta_description: "Cilium 1.18 introduces built-in eBPF gateway diagnostics for Kubernetes clusters.",
            body_mdx: "## What changed\n\nCilium 1.18 adds native eBPF gateway diagnostics that surface dropped packets directly from `kubectl` without installing extra sidecars.\n\n## How to verify\n\n```bash\nkubectl -n kube-system get pods -l k8s-app=cilium\n```\n\nOperators can inspect packet drops with low overhead.",
          })}::jsonb,
          ${JSON.stringify({ body: pRow!.body })}::jsonb,
          '[]'::jsonb
        )
        returning id`),
    );

    const out = await handoff.handOffToCms(dRow!.id, db);
    expect(out.handedOff).toBe(true);
    expect(out.imageJobId).toBeTruthy();
    // The automatic cover is the editor's simple request (2026-12-04): title and summary as written, no look, no review.
    const [cover] = await db.select().from(schema.mediaGenerationJob).where(sql`id = ${out.imageJobId}::uuid`);
    expect(cover).toMatchObject({ purpose: "featured", source: "prompt", preset: null, requestedCount: 1, request: expect.objectContaining({ enhance: false, review: false }) });
    expect(cover!.prompt).toBe('Editorial cover illustration for a technology article titled "Cilium 1.18 adds native eBPF gateway diagnostics". Cilium 1.18 introduces built-in eBPF gateway diagnostics for Kubernetes clusters. Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks.');

    // Featured image generation flow was triggered for the post.
    expect(agentCalls.some((c) => c.path === "/flows/image_generation_flow/kickoff")).toBe(true);

    // Nothing is scheduled by the handoff: the item is "drafted" and the editorial pipeline takes it from there.
    const [updatedPost] = rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${draftPost.postId}`));
    expect(updatedPost!.status).toBe("draft");
    expect((await cal.getItem(calId))!.pipelineState).toBe("article_drafted");
  });

  it("hands off without requesting a cover while paused with \"also stop writing and images\" (D-184)", async () => {
    const { saveEditorialSettings, DEFAULT_EDITORIAL_SETTINGS } = await import("@/lib/editorial/settings");
    await saveEditorialSettings({ ...DEFAULT_EDITORIAL_SETTINGS, paused: true, pauseStopsWork: true }, { id: "admin", label: "admin@example.com" });
    const calId = (await cal.createItemWithMeta({ title: "Envoy Gateway 1.6 adds rate limit observability", category: "kubernetes", targetDate: "2027-07-02", targetTime: "11:00" }, { source: "news", brief: { collection: "news" } }))!;
    const draftPost = await cal.createDraftFromItem(calId, ADMIN);
    const [pRow] = rowsOf<{ body: string; version: number }>(await db.execute(sql`select body, version from post where id = ${draftPost.postId}`));
    const doc = {
      title: "Envoy Gateway 1.6 adds rate limit observability",
      meta_description: "Envoy Gateway 1.6 exposes rate limit decisions as metrics for Kubernetes operators.",
      body_mdx: "## What changed\n\nEnvoy Gateway 1.6 exports every rate limit decision as a Prometheus metric, labelled by route and descriptor.\n\n## How to verify\n\n```bash\nkubectl -n envoy-gateway-system get pods\n```\n\nOperators can alert on rejected requests per route.",
    };
    const [dRow] = rowsOf<{ id: string }>(
      await db.execute(sql`
        insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, document, base_snapshot, flags)
        values (${draftPost.postId}, 'news', 'new_article', 'manual', 'ready_for_review', ${Number(pRow!.version)}, ${calId}::uuid, ${JSON.stringify(doc)}::jsonb, ${JSON.stringify({ body: pRow!.body })}::jsonb, '[]'::jsonb)
        returning id`),
    );
    const out = await handoff.handOffToCms(dRow!.id, db);
    expect(out).toMatchObject({ handedOff: true, imageJobId: null });
    expect(await db.select().from(schema.mediaGenerationJob)).toEqual([]);
    const item = (await cal.getItem(calId))!;
    expect(item.pipelineState).toBe("article_drafted");
    expect(agentCalls.some((c) => c.path === "/flows/image_generation_flow/kickoff")).toBe(false);
  });

  it("auto-attaches a completed featured image from image_generation_flow onto a post without featuredImage", async () => {
    const [post] = await db
      .insert(schema.post)
      .values({
        collection: "news",
        slug: "ebpf-cover-attach-test",
        title: "Cilium eBPF cover attachment verification test",
        description: "Cilium introduces built-in eBPF gateway diagnostics for Kubernetes clusters with low overhead.",
        body: "## Overview\n\nCilium introduces built-in eBPF gateway diagnostics that surface dropped packets directly from `kubectl` without installing extra sidecars.\n\n## Verification\n\nOperators can inspect packet drops cleanly across nodes.",
        category: "kubernetes",
        tags: ["kubernetes"],
        sources: [{ title: "Cilium Release Notes", url: "https://cilium.io/blog/cilium-1-18", publisher: "cilium.io" }],
        contentType: "news",
        status: "scheduled",
        publishedAt: new Date("2027-07-01T05:30:00Z"),
        authorId: "admin",
      })
      .returning();

    const created = await mediaJobs.createJob(
      { kind: "person", actor: ADMIN },
      { kind: "image", purpose: "featured", source: "summary", prompt: "", postId: post!.id, count: 1, mode: "crew", review: true, enhance: true },
    );

    const png = await sharp({ create: { width: 1200, height: 675, channels: 3, background: { r: 24, g: 80, b: 140 } } }).png().toBuffer();
    const [jobRow] = await db.select().from(schema.mediaGenerationJob).where(sql`id = ${created.job.id}::uuid`);
    const saved = await mediaService.generateImageCandidates(
      jobRow!,
      { prompt: "Clean explainer diagram of eBPF packet routing in Kubernetes", attempt: 1 },
      {
        fetchImpl: async (url, init) => {
          const u = new URL(String(url));
          if (u.pathname.endsWith("/images/generations")) {
            return Response.json({ data: [{ b64_json: png.toString("base64") }] }, { headers: { "x-litellm-response-cost": "0.02" } });
          }
          return globalThis.fetch(url, init);
        },
      },
    );

    await mediaJobs.completeJob(created.job.id, created.job.runId, [
      {
        id: saved[0]!.id,
        keep: true,
        metadata: {
          filename: "ebpf-cover",
          title: "eBPF cover",
          alt: "Abstract Kubernetes network diagram showing eBPF packet routing",
          caption: "",
          description: "",
          tags: ["kubernetes"],
        },
      },
    ]);

    const [after] = rowsOf<{ featured_image: { src: string; alt: string; width: number; height: number } | null }>(
      await db.execute(sql`select featured_image from post where id = ${post!.id}`),
    );
    expect(after!.featured_image).toMatchObject({
      alt: "Abstract Kubernetes network diagram showing eBPF packet routing",
      width: 1200,
      height: 675,
    });
    expect(after!.featured_image!.src).toMatch(/^\/media\//);
  });

  it("persists regeneration comments on the calendar brief and passes accumulated comments to content_research_agent_flow (D-197)", async () => {
    const calId = await cal.createItem({
      title: "Debugging Kubernetes DNS timeouts in EKS",
      category: "kubernetes",
      targetDate: "2027-08-01",
      targetTime: "09:00",
    });
    const { postId } = await cal.createDraftFromItem(calId, ADMIN);
    await db.execute(sql`update post set body = '## Intro\n\nFull written draft content that is ready for review.' where id = ${postId}`);

    // First regeneration comment.
    const r1 = await orch.improveCalendarDraft(calId, ADMIN, "Add a CoreDNS ndots:5 troubleshooting section");
    expect(r1.runId).toBeTruthy();

    const firstKickoff = agentCalls.find((c) => c.path === "/flows/content_research_agent_flow/kickoff");
    expect((firstKickoff!.body.inputs as { feedback?: string }).feedback).toContain("Add a CoreDNS ndots:5 troubleshooting section");

    // Mark the first draft as failed to verify regeneration also works from failed drafts with accumulated comments.
    await db.execute(sql`update seo_drafts set status = 'generation_failed' where calendar_id = ${calId}::uuid`);

    const r2 = await orch.improveCalendarDraft(calId, ADMIN, "Include kubectl get svc -n kube-system verification");
    expect(r2.runId).toBeTruthy();

    const secondKickoff = agentCalls.filter((c) => c.path === "/flows/content_research_agent_flow/kickoff").at(-1);
    const feedback = (secondKickoff!.body.inputs as { feedback?: string }).feedback ?? "";
    expect(feedback).toContain("Add a CoreDNS ndots:5 troubleshooting section");
    expect(feedback).toContain("Include kubectl get svc -n kube-system verification");

    const updatedItem = await cal.getItem(calId);
    const comments = (updatedItem!.brief.reviewComments as { text: string }[]) ?? [];
    expect(comments.map((c) => c.text)).toEqual([
      "Add a CoreDNS ndots:5 troubleshooting section",
      "Include kubectl get svc -n kube-system verification",
    ]);
  });
});
