import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * KAN-165 (D-396): docs/engineering/master-ruleset.json is the ruleset the owner imports into GitHub so master only
 * merges after the checks pass (GitHub refused an agent's ruleset change). GitHub cannot tell a required check that no
 * workflow ever reports from one that is still running: a renamed job would leave every pull request waiting forever,
 * and a misspelt context is never enforced. This test keeps the file and the workflows in step.
 */

const ROOT = path.resolve(__dirname, "..");
const ruleset = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/engineering/master-ruleset.json"), "utf8")) as {
  target: string;
  enforcement: string;
  conditions: { ref_name: { include: string[] } };
  bypass_actors: unknown[];
  rules: { type: string; parameters?: { required_status_checks?: { context: string; integration_id?: number }[] } }[];
};
/** GitHub Actions' app id: the checks must come from Actions, not from any app that posts a status of that name. */
const GITHUB_ACTIONS_APP_ID = 15368;

type Job = { name?: string; strategy?: { matrix?: Record<string, unknown> } };
type Workflow = { on?: unknown; jobs?: Record<string, Job> };

/** The check-run names each job of a pull_request workflow reports (a matrix name expanded over its values). */
function pullRequestCheckNames(): Map<string, string> {
  const names = new Map<string, string>();
  const dir = path.join(ROOT, ".github/workflows");
  for (const file of fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    const wf = parse(fs.readFileSync(path.join(dir, file), "utf8")) as Workflow;
    const on = wf.on;
    const triggers = typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys((on as object) ?? {});
    if (!triggers.includes("pull_request")) continue;
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
      const template = job.name ?? id;
      let expanded = [template];
      for (const [key, values] of Object.entries(job.strategy?.matrix ?? {})) {
        if (!Array.isArray(values)) continue;
        const marker = new RegExp(`\\$\\{\\{\\s*matrix\\.${key}\\s*\\}\\}`, "g");
        if (!expanded.some((n) => marker.test(n))) continue;
        expanded = expanded.flatMap((n) => values.map((v) => n.replace(marker, String(v))));
      }
      for (const n of expanded) names.set(n, `${file}#${id}`);
    }
  }
  return names;
}

const required = ruleset.rules.find((r) => r.type === "required_status_checks")?.parameters?.required_status_checks ?? [];

describe("master ruleset (docs/engineering/master-ruleset.json)", () => {
  it("protects the default branch with no bypass", () => {
    expect(ruleset.target).toBe("branch");
    expect(ruleset.enforcement).toBe("active");
    expect(ruleset.conditions.ref_name.include).toEqual(["~DEFAULT_BRANCH"]);
    expect(ruleset.bypass_actors).toEqual([]);
    const types = ruleset.rules.map((r) => r.type);
    for (const t of ["deletion", "non_fast_forward", "pull_request", "required_status_checks"]) expect(types).toContain(t);
  });

  it("requires only checks that a pull_request workflow job really reports, from GitHub Actions", () => {
    const reported = pullRequestCheckNames();
    expect(required.length).toBeGreaterThan(0);
    for (const check of required) {
      expect(reported.has(check.context), `required check "${check.context}" is reported by no pull_request job`).toBe(true);
      expect(check.integration_id).toBe(GITHUB_ACTIONS_APP_ID);
    }
    expect(new Set(required.map((c) => c.context)).size).toBe(required.length);
  });

  it("requires every check the release waits for (check, the test shards, seo-agent) and the repository hygiene", () => {
    const contexts = required.map((c) => c.context);
    for (const c of ["hygiene", "check", "test (1/4)", "test (2/4)", "test (3/4)", "test (4/4)", "seo-agent"]) expect(contexts).toContain(c);
  });
});
