import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

/**
 * KAN-162 (D-395): the editorial emergency control. The mode is stored with a version (compare-and-set) in the
 * editorial settings document, audited in the same transaction, served to the SEO agent on /flow-switches (which
 * refuses and stops runs: seo-agent/tests/test_emergency_mode.py), and applied by every automatic step through
 * getEditorialSettings (Drain and Stop hold publishing, writing and images; Human approval only blocks auto-publish).
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "vitest" }),
  cookies: async () => ({
    getAll: () => [],
    get: () => undefined,
    has: () => false,
  }),
}));
vi.mock("next/cache", () => ({
  revalidatePath: () => {},
  revalidateTag: () => {},
  updateTag: () => {},
}));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  ...r2,
}));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({
  getSessionUser: async () => currentUser,
  requireRole: async () => currentUser,
  requireUser: async () => currentUser,
}));

const policy = await import("@/lib/editorial/policy");
const settingsLib = await import("@/lib/editorial/settings");
const pipeline = await import("@/lib/editorial/pipeline");
const publication = await import("@/lib/editorial/publication");
const cal = await import("@/lib/seo-intel/calendar");
const posts = await import("@/lib/posts");
const catalog = await import("@/lib/crewai/catalog");
const keys = await import("@/lib/editorial/calendar-address-keys");
const { attentionRows } = await import("@/components/editorial/NeedsAttention");

const ADMIN = {
  id: "admin",
  role: "admin" as const,
  label: "admin@example.com",
};
const actor = { id: "admin", label: "admin@example.com" };
const as = (role: "admin" | "author"): SessionUser => ({
  id: role,
  name: role,
  email: `${role}@example.com`,
  role,
  emailVerified: true,
  image: null,
  sessionCreatedAt: new Date(),
});
const NOW = new Date("2027-06-15T04:30:00Z");
const env = { ...process.env };
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  currentUser = null;
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    {
      id: "author",
      name: "Author",
      email: "author@example.com",
      role: "author",
    },
  ]);
  await db
    .insert(schema.authorProfile)
    .values({ userId: "admin", slug: "admin", displayName: "Admin" });
  // The agent does not take calendar publications here, so the web app publishes them itself (as in editorial-automation).
  vi.stubGlobal("fetch", async (url: string) =>
    new URL(String(url)).pathname.startsWith("/editorial/publications/")
      ? new Response(JSON.stringify({ error: "agent down" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        })
      : new Response(
          JSON.stringify({
            run_id: crypto.randomUUID(),
            status: "queued",
            existing: false,
          }),
          { status: 202, headers: { "Content-Type": "application/json" } },
        ),
  );
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

const modeAudit = async () =>
  rowsOf<{ action: string; detail: Record<string, unknown> }>(
    await db.execute(
      sql`select action, detail from audit_log where action = 'editorial.mode' order by id`,
    ),
  );

describe("the mode applied to the settings (pure)", () => {
  const base = {
    ...policy.DEFAULT_EDITORIAL_SETTINGS,
    policy: "auto" as const,
    requireApproval: false,
  };

  it("leaves Normal as configured", () => {
    expect(policy.effectiveEditorialSettings(base)).toEqual(base);
  });

  it("holds publishing, writing and images under Drain and Stop, with the mode as the reason", () => {
    for (const mode of ["drain", "stop"] as const) {
      const s = policy.effectiveEditorialSettings({
        ...base,
        mode,
        modeReason: "bad source",
      });
      expect(s).toMatchObject({
        paused: true,
        pauseStopsWork: true,
        policy: "auto",
      });
      expect(s.pauseReason).toContain(policy.MODE_LABELS[mode]);
      expect(policy.workHalted(s)).toBe(true);
    }
    // A pause the owner set keeps its own reason.
    expect(
      policy.effectiveEditorialSettings({
        ...base,
        mode: "drain",
        paused: true,
        pauseReason: "holiday",
      }).pauseReason,
    ).toBe("holiday");
  });

  it("forces approval under Human approval only", () => {
    expect(
      policy.effectiveEditorialSettings({ ...base, mode: "approval_only" }),
    ).toMatchObject({
      policy: "approval",
      requireApproval: true,
      paused: false,
    });
    expect(
      policy.effectiveEditorialSettings({
        ...base,
        policy: "drafts",
        mode: "approval_only",
      }).policy,
    ).toBe("drafts");
    expect(
      pipeline.waitingNote(
        policy.effectiveEditorialSettings({ ...base, mode: "approval_only" }),
        { schedule_origin: null, target_date: "2027-07-01", brief: {} },
      ),
    ).toMatch(/Waiting for approval/);
  });
});

describe("storing the mode", () => {
  it("starts at Normal, version 0, for a document saved before the mode existed", async () => {
    await db
      .insert(schema.setting)
      .values({
        key: settingsLib.EDITORIAL_SETTINGS_KEY,
        value: { policy: "auto", requireApproval: true, paused: false },
      });
    expect(await settingsLib.getStoredEditorialSettings()).toMatchObject({
      policy: "auto",
      mode: "normal",
      modeVersion: 0,
    });
  });

  it("changes the mode compare-and-set, with its audit entry, and raises the version", async () => {
    const r = await settingsLib.setMode(
      "drain",
      0,
      "  checking a bad source ",
      actor,
      NOW,
    );
    expect(r.changed).toBe(true);
    expect(r.after).toMatchObject({
      mode: "drain",
      modeVersion: 1,
      modeChangedBy: "admin@example.com",
      modeChangedAt: NOW.toISOString(),
      modeReason: "checking a bad source",
    });
    expect(await modeAudit()).toEqual([
      {
        action: "editorial.mode",
        detail: {
          from: "normal",
          to: "drain",
          reason: "checking a bad source",
          version: 1,
        },
      },
    ]);
    // Choosing the mode already set changes nothing and logs nothing.
    expect((await settingsLib.setMode("drain", 1, "", actor)).changed).toBe(
      false,
    );
    expect(await modeAudit()).toHaveLength(1);
    // Back to Normal drops the reason.
    expect(
      (await settingsLib.setMode("normal", 1, "ignored", actor)).after,
    ).toMatchObject({ mode: "normal", modeVersion: 2, modeReason: "" });
  });

  it("refuses a change made on an old version: two admins at once, the first wins and nothing is written for the second", async () => {
    const results = await Promise.allSettled([
      settingsLib.setMode("stop", 0, "first", actor),
      settingsLib.setMode("approval_only", 0, "second", {
        id: "admin",
        label: "other@example.com",
      }),
    ]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.reason).toBeInstanceOf(settingsLib.EditorialModeConflict);
    expect(
      (
        lost[0]!.reason as InstanceType<
          typeof settingsLib.EditorialModeConflict
        >
      ).status,
    ).toBe(409);
    const stored = await settingsLib.getStoredEditorialSettings();
    expect(stored.modeVersion).toBe(1);
    expect(await modeAudit()).toHaveLength(1);
    expect((await modeAudit())[0]!.detail.to).toBe(stored.mode);
  });

  it("is never changed by a settings save, and a save never stores the mode's effect", async () => {
    await settingsLib.saveEditorialSettings(
      {
        ...policy.DEFAULT_EDITORIAL_SETTINGS,
        policy: "auto",
        requireApproval: false,
      },
      actor,
    );
    await settingsLib.setMode("approval_only", 0, "", actor);
    // The form shows and saves the stored document (with its mode, which the input ignores).
    const shown = await settingsLib.getStoredEditorialSettings();
    expect(shown).toMatchObject({
      policy: "auto",
      requireApproval: false,
      mode: "approval_only",
    });
    await settingsLib.saveEditorialSettings(
      { ...shown, mode: "normal", modeVersion: 0, times: ["09:00"] },
      actor,
    );
    expect(await settingsLib.getStoredEditorialSettings()).toMatchObject({
      policy: "auto",
      requireApproval: false,
      mode: "approval_only",
      modeVersion: 1,
      times: ["09:00"],
    });
    // The automation sees the mode applied; the pause button's own save keeps the mode too.
    expect(await settingsLib.getEditorialSettings()).toMatchObject({
      policy: "approval",
      requireApproval: true,
    });
    await settingsLib.setPaused(true, "x", actor);
    expect((await settingsLib.getStoredEditorialSettings()).mode).toBe(
      "approval_only",
    );
  });

  it("keeps a Drain or Stop when the rest of the document no longer validates", async () => {
    await db
      .insert(schema.setting)
      .values({
        key: settingsLib.EDITORIAL_SETTINGS_KEY,
        value: { policy: "bogus", mode: "stop", modeVersion: 4 },
      });
    expect(await settingsLib.getStoredEditorialSettings()).toMatchObject({
      policy: null,
      mode: "stop",
      modeVersion: 4,
    });
    expect((await settingsLib.getEditorialSettings()).paused).toBe(true);
  });

  it("serves the mode to the SEO agent with the flow switches", async () => {
    expect(await catalog.flowSwitches()).toMatchObject({
      mode: "normal",
      modeChangedAt: null,
    });
    await settingsLib.setMode("stop", 0, "", actor, NOW);
    expect(await catalog.flowSwitches()).toMatchObject({
      mode: "stop",
      modeChangedAt: NOW.toISOString(),
    });
  });
});

async function cover() {
  const [m] = await db
    .insert(schema.media)
    .values({
      filename: "cover.png",
      contentType: "image/png",
      storageKey: `test/${crypto.randomUUID()}.png`,
      storageBackend: "r2",
      sizeBytes: 1000,
      width: 1376,
      height: 768,
      alt: "Abstract cover",
    })
    .returning();
  return {
    src: `/media/${m!.id}/cover.png`,
    alt: "Abstract isometric illustration of a Kubernetes cluster",
    width: 1376,
    height: 768,
  };
}

async function draftedItem(title: string, date: string, time: string) {
  const id = (await cal.createItemWithMeta(
    { title, category: "kubernetes", targetDate: date, targetTime: time },
    { source: "manual", brief: {} },
  ))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`
    update post set
      body = ${"## Why DNS times out\n\nCoreDNS answers slowly when ndots is high and search domains multiply every lookup.\n\n## Fix it\n\nLower ndots in the pod spec and verify with `kubectl exec`."},
      description = ${`${title}: what goes wrong, how to fix it and how to check that the fix holds.`},
      featured_image = ${JSON.stringify(await cover())}::jsonb
    where id = ${postId}`);
  await pipeline.moveTo(id, "article_drafted", { actor: "test" });
  await publication.markTopicValidated(
    id,
    ADMIN,
    "Checked by the editor in the test.",
  );
  return { id, postId };
}
const state = async (id: string) =>
  rowsOf<{ pipeline_state: string; pipeline_note: string | null }>(
    await db.execute(
      sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`,
    ),
  )[0]!;
const postStatus = async (id: string) =>
  rowsOf<{ status: string }>(
    await db.execute(sql`select status from post where id = ${id}`),
  )[0]!.status;

describe("the automation under the mode", () => {
  it("Human approval only blocks auto-publish: nothing is scheduled by itself, and an automation-scheduled post is held at its time", async () => {
    await settingsLib.saveEditorialSettings(
      {
        ...policy.DEFAULT_EDITORIAL_SETTINGS,
        policy: "auto",
        requireApproval: false,
      },
      actor,
    );
    const scheduled = await draftedItem(
      "Debugging Kubernetes DNS timeouts in EKS clusters",
      "2027-07-01",
      "11:00",
    );
    await pipeline.editorialTick(NOW);
    expect((await state(scheduled.id)).pipeline_state).toBe("scheduled");

    await settingsLib.setMode("approval_only", 0, "", actor);
    const waiting = await draftedItem(
      "Hardening EKS node groups with Bottlerocket",
      "2027-07-02",
      "11:00",
    );
    await pipeline.editorialTick(NOW);
    expect(await state(waiting.id)).toMatchObject({
      pipeline_state: "content_validated",
      pipeline_note: expect.stringMatching(/Waiting for approval/),
    });
    expect(await postStatus(waiting.postId)).toBe("draft");
    // The post the automation scheduled before is checked again at its time and needs a person's approval now.
    expect(
      await posts.publishDuePosts(new Date("2027-07-01T05:31:00Z")),
    ).toEqual([]);
    expect(await postStatus(scheduled.postId)).not.toBe("published");
  });

  it("Drain holds automation-scheduled posts until Normal", async () => {
    await settingsLib.saveEditorialSettings(
      {
        ...policy.DEFAULT_EDITORIAL_SETTINGS,
        policy: "auto",
        requireApproval: false,
      },
      actor,
    );
    const item = await draftedItem(
      "Debugging Kubernetes DNS timeouts in EKS clusters",
      "2027-07-01",
      "11:00",
    );
    await pipeline.editorialTick(NOW);
    await settingsLib.setMode("drain", 0, "", actor);
    expect(
      await posts.publishDuePosts(new Date("2027-07-01T05:31:00Z")),
    ).toEqual([]);
    expect(await postStatus(item.postId)).toBe("scheduled");
    await settingsLib.setMode("normal", 1, "", actor);
    expect(
      await posts.publishDuePosts(new Date("2027-07-01T05:32:00Z")),
    ).toEqual([item.postId]);
  });
});

describe("POST /api/admin/editorial/mode", () => {
  const route = async () =>
    await import("@/app/api/admin/editorial/mode/route");
  const call = async (body: unknown) =>
    (await route()).POST(
      new Request("https://jithendar.com/api/admin/editorial/mode", {
        method: "POST",
        headers: {
          origin: "https://jithendar.com",
          host: "jithendar.com",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );

  it("is for admins only", async () => {
    currentUser = as("author");
    expect((await call({ mode: "stop", version: 0 })).status).toBe(403);
    expect((await settingsLib.getStoredEditorialSettings()).mode).toBe(
      "normal",
    );
  });

  it("sets the mode, refuses an unknown one, and answers 409 with the current mode when the version is old", async () => {
    currentUser = as("admin");
    expect((await call({ mode: "panic", version: 0 })).status).toBe(400);
    const ok = await call({ mode: "drain", version: 0, reason: "incident" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      mode: "drain",
      version: 1,
      reason: "incident",
      changed: true,
    });
    const stale = await call({ mode: "stop", version: 0 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: "conflict",
      current: { mode: "drain", version: 1 },
    });
    const got = await (
      await route()
    ).GET(new Request("https://jithendar.com/api/admin/editorial/mode"));
    expect(await got.json()).toMatchObject({ mode: "drain", version: 1 });
  });
});

describe("on the Calendar", () => {
  it("has an Emergency control panel, closed by default, reachable by its anchor", () => {
    expect(keys.CALENDAR_PANELS).toContain("control");
    expect(keys.openPanelsOf({})).toEqual(["planner"]);
    expect(keys.panelToggleHref({}, "control", true)).toBe(
      "/admin/calendar?panels=planner%2Ccontrol#emergency-control",
    );
    expect(keys.calendarSectionHref("emergency-control", {}, {})).toBe(
      "/admin/calendar?panels=planner%2Ccontrol#emergency-control",
    );
  });

  it("puts a mode other than Normal first among what needs attention", () => {
    const rest = {
      failed: 0,
      stuck: [],
      stuckAfterHours: null,
      pastDue: 0,
      pastDueHref: "",
      readyToReview: 0,
      policyHref: "",
      stuckHref: "",
    };
    expect(
      attentionRows({
        ...rest,
        settings: { ...policy.DEFAULT_EDITORIAL_SETTINGS, policy: "auto" },
      }).map((r) => r.id),
    ).not.toContain("mode");
    expect(
      attentionRows({
        ...rest,
        settings: {
          ...policy.DEFAULT_EDITORIAL_SETTINGS,
          policy: "auto",
          mode: "stop",
        },
      })[0]!.id,
    ).toBe("mode");
  });
});
