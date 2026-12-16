import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// D-401 (KAN-178, KAN-181): the final acceptance steps are prepared, not run. Each step must keep what the owner needs
// to run it and what counts as a pass, and the 72-hour plan must keep its approval sections and say it has not started.
const dir = join(process.cwd(), "docs", "engineering");
const read = (name: string): string => readFileSync(join(dir, name), "utf8");

function steps(text: string): string[] {
  return text.split(/^## Step /m).slice(1);
}

describe("final acceptance runbook", () => {
  const runbook = read("final-acceptance-runbook.md");

  it("has the seven steps of the review's section 6, in order", () => {
    const titles = steps(runbook).map((s) => s.split("\n")[0] ?? "");
    expect(titles).toHaveLength(7);
    const expected = [/restore/i, /topic finder/i, /20 technical drafts/i, /lab evidence/i, /emergency control/i, /interruption and recovery/i, /72-hour/i];
    expected.forEach((re, i) => expect(titles[i]).toMatch(re));
    titles.forEach((t, i) => expect(t.startsWith(`${i + 1}.`)).toBe(true));
  });

  it("gives every step a runbook, what it needs from the owner and a pass", () => {
    for (const s of steps(runbook)) {
      expect(s).toMatch(/\*\*Runbook\.\*\*/);
      expect(s).toMatch(/\*\*Needs from the owner\.\*\*/);
      expect(s).toMatch(/\*\*Pass\.\*\*/);
    }
  });

  it("gives every step before the observation an abort and a record", () => {
    for (const s of steps(runbook).slice(0, 6)) {
      expect(s).toMatch(/\*\*Abort\.\*\*/);
      expect(s).toMatch(/\*\*Record\.\*\*/);
    }
  });

  it("keeps the production safety rules", () => {
    expect(runbook).toMatch(/Nothing in this file has been run/);
    expect(runbook).toMatch(/Automatic publishing stays off/);
    expect(runbook).toMatch(/Human approval only/);
  });
});

describe("72-hour validation plan", () => {
  const plan = read("72h-validation-plan.md");

  it("keeps the sections the owner approves", () => {
    for (const h of ["Scope", "Owner decisions (fill in before approval)", "Preconditions", "Success criteria", "Abort conditions", "Rollback", "Evidence checklist (MCP read tools)", "Report"]) {
      expect(plan).toContain(`\n## ${h}\n`);
    }
  });

  it("covers the known failure cases and says it has not started", () => {
    expect(plan).toMatch(/budget exhausted mid-window/);
    expect(plan).toMatch(/agent outage/);
    expect(plan).toMatch(/not approved, not\s+started/);
    expect(plan).toMatch(/No automatic publication/);
  });
});
