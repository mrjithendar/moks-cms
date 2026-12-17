import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * D-435: every KAN-188 switch, limit and credential the web app reads can be set in Admin settings, and an admin-saved
 * value wins over the deployment's, while a caller that passes its own env (the tests, the agent's callbacks) keeps it.
 */
const saved: Record<string, string | undefined> = {};
const calls: Array<{ fresh?: boolean }> = [];
vi.mock("@/lib/runtime-settings", async (orig) => {
  const real = await orig<typeof import("@/lib/runtime-settings")>();
  return {
    ...real,
    effectiveEnv: async (opts: { fresh?: boolean } = {}) => {
      calls.push(opts);
      return { ...process.env, ...saved };
    },
  };
});

const { GROUPS } = await import("@/lib/runtime-settings");
const areas = await import("@/lib/settings-areas");
const { SECTION_RENDERS } = await import("@/app/admin/settings/sections");
const { runtimeEnv } = await import("@/lib/runtime-env");

const KAN188 = [
  "LAB_CLOUD_PLANNING", "LAB_EVIDENCE_DRAFTS", "LAB_MEDIA", "LAB_MEDIA_KINDS", "LAB_EVIDENCE_INGEST", "LAB_LEARNING_SUGGESTIONS",
  "LAB_EVIDENCE_REUSE", "LAB_COST_FORECAST", "MODEL_OPT_TRIALS", "LAB_EVIDENCE_REUSE_MAX_AGE_HOURS", "LAB_LEARNING_MIN_SAMPLE",
  "LAB_LEARNING_WINDOW_DAYS", "LAB_COST_MIN_HISTORY", "LAB_COST_WINDOW_DAYS", "MODEL_OPT_MIN_PAIRS", "MODEL_OPT_MIN_HELD_OUT",
  "LAB_PUBLISH", "LAB_PUBLISH_REPO", "LAB_PUBLISH_GITHUB_TOKEN", "DISTRIBUTION_LIVE_ADAPTERS", "DISTRIBUTION_PAUSED",
  "DISTRIBUTION_MAX_ATTEMPTS", "DISTRIBUTION_TIMEOUT_MS", "DISTRIBUTION_RATE_LINKEDIN", "DISTRIBUTION_RATE_X",
  "DISTRIBUTION_RATE_NEWSLETTER", "DISTRIBUTION_RATE_RSS", "DISTRIBUTION_RATE_GITHUB", "LINKEDIN_ACCESS_TOKEN",
  "LINKEDIN_AUTHOR_URN", "LINKEDIN_API_VERSION", "X_USER_ACCESS_TOKEN", "X_ACCOUNT_HANDLE", "GITHUB_CROSSLINK_TOKEN",
  "GITHUB_CROSSLINK_REPO", "INDEXING_SUBMISSIONS_PAUSED", "INDEXING_MAX_ATTEMPTS", "INDEXNOW_DAILY_QUOTA",
  "BING_WEBMASTER_DAILY_QUOTA", "BING_WEBMASTER_API_KEY", "SEO_ATTENTION_PAUSED", "SEO_AI_GEO_RECOMMENDATIONS_PAUSED",
  "SEO_AI_VISIBILITY_DISABLED_PROVIDERS", "EDITORIAL_TIMELINE_STAGE_DETAILS", "ALERTMANAGER_WEBHOOK_TOKEN",
  // KAN-238: the claim verification pilot.
  "CLAIM_VERIFICATION_PILOT",
];

describe("KAN-188 settings in Admin settings (D-435)", () => {
  it("has a field for every KAN-188 setting, each in a section that is drawn, secrets only in Integrations", () => {
    const fields = new Map(GROUPS.flatMap((g) => g.fields.map((f) => [f.env, { group: g.id, type: f.type }] as const)));
    for (const env of KAN188) {
      const f = fields.get(env);
      expect(f, env).toBeDefined();
      const section = areas.settingsSection(f!.group);
      expect(section, `${env} → ${f!.group}`).toBeDefined();
      expect(SECTION_RENDERS[f!.group], f!.group).toBeDefined();
      if (f!.type === "secret") expect(section!.category, env).toBe("integrations");
    }
    // The switches offer On, Off and the deployment's default, so the admin can turn a feature either way.
    for (const env of ["LAB_EVIDENCE_DRAFTS", "LAB_COST_FORECAST", "MODEL_OPT_TRIALS", "DISTRIBUTION_LIVE_ADAPTERS", "CLAIM_VERIFICATION_PILOT"]) {
      const field = GROUPS.flatMap((g) => g.fields).find((x) => x.env === env)!;
      expect(field.options?.map((o) => o.value), env).toEqual(["on", "off"]);
    }
    // Read only when a pod starts, with the span filter: stays in the deployment.
    expect(fields.has("LINEAGE_EXPORT_ENABLED")).toBe(false);
    // Real cloud access and provisioning stay deploy-time switches with the kill switch (D-415).
    for (const env of ["LAB_CLOUD_CREDENTIALS", "LAB_CLOUD_PROVISIONING"]) expect(fields.has(env), env).toBe(false);
    expect(areas.settingsSection("agent-slos")?.category).toBe("system");
  });

  it("uses an admin-saved value over the deployment's, and a caller's own env as given", async () => {
    const { labDraftingEnabled } = await import("@/lib/lab-experiments/article/evidence");
    const { costConfig } = await import("@/lib/lab-cost/config");
    const { distributionConfig } = await import("@/lib/distribution/config");
    const { claimPilotEnabled } = await import("@/lib/editorial/claim-pilot");
    saved.CLAIM_VERIFICATION_PILOT = "on";
    expect(claimPilotEnabled(await runtimeEnv())).toBe(true);
    expect(claimPilotEnabled(await runtimeEnv({ CLAIM_VERIFICATION_PILOT: "off" }))).toBe(false);
    saved.LAB_EVIDENCE_DRAFTS = "on";
    saved.LAB_COST_FORECAST = "on";
    saved.DISTRIBUTION_PAUSED = "on";
    expect(labDraftingEnabled(await runtimeEnv())).toBe(true);
    expect(costConfig(await runtimeEnv()).forecasting).toBe(true);
    expect(distributionConfig(await runtimeEnv()).pausedByEnv).toBe(true);
    const own = { LAB_EVIDENCE_DRAFTS: "off" };
    expect(await runtimeEnv(own)).toBe(own);
    expect(labDraftingEnabled(await runtimeEnv(own))).toBe(false);
    calls.length = 0;
    await runtimeEnv(undefined, { fresh: true });
    expect(calls).toEqual([{ fresh: true }]);
  });
});
