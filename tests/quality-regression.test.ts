import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DATASET_DIR, datasetProblems, runCase, summarize, type RegressionFile } from "@/lib/editorial/quality/regression";

// KAN-176 (D-400): the content quality regression dataset, run against the deterministic quality code. Nothing here
// calls a model, the database or the network, so it runs in CI on every change and spends nothing.
const dir = path.join(process.cwd(), DATASET_DIR);
const files: RegressionFile[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as RegressionFile);
const cases = files.flatMap((f) => f.cases);

describe("quality regression dataset", () => {
  it("holds at least 100 labelled cases with each category's minimum and both kinds of label", () => {
    expect(datasetProblems(files)).toEqual([]);
    expect(cases.length).toBeGreaterThanOrEqual(100);
  });

  it("names the ticket of every known failure and explains it", () => {
    for (const c of cases.filter((x) => x.knownFailure)) {
      expect(c.knownFailure!.ticket, c.id).toMatch(/^KAN-\d+$/);
      expect(c.knownFailure!.explanation.length, c.id).toBeGreaterThan(20);
    }
  });

  describe.each(files.map((f) => [f.category, f] as const))("%s", (_category, file) => {
    it.each(file.cases.map((c) => [c.id, c] as const))("%s", (_id, c) => {
      const run = runCase(c);
      // A known failure (an open ticket) is recorded, not hidden: it must still fail, and the day it starts passing the
      // label comes off so the ticket's fix is checked.
      if (c.knownFailure) expect(run.result, `${c.id} now passes: remove its knownFailure and check ${c.knownFailure.ticket}`).toBe("expected_fail");
      else expect(run.actual, `${c.id}: ${c.title}`).toMatchObject(Object.fromEntries(Object.entries(c.expected).filter(([k]) => k !== "has" && k !== "lacks")));
      expect(run.result === "pass" || run.result === "expected_fail", `${c.id} gave ${JSON.stringify(run.actual)}`).toBe(true);
    });
  });

  it("reports a regression as a fail and a fixed known failure as an unexpected pass", () => {
    const base = { id: "x", category: "governance" as const, title: "t", should: "flag" as const, input: { kind: "approver" as const, actor: null } };
    expect(runCase({ ...base, expected: { canApprove: false } }).result).toBe("pass");
    expect(runCase({ ...base, expected: { canApprove: true } }).result).toBe("fail");
    expect(runCase({ ...base, expected: { canApprove: true }, knownFailure: { ticket: "KAN-1", explanation: "e" } }).result).toBe("expected_fail");
    expect(runCase({ ...base, expected: { canApprove: false }, knownFailure: { ticket: "KAN-1", explanation: "e" } }).result).toBe("unexpected_pass");
    expect(datasetProblems([{ category: "governance", cases: [{ ...base, expected: {} }] }]).length).toBeGreaterThan(0);
  });

  it("summarises every case once", () => {
    const s = summarize(cases.map(runCase));
    expect(s.total).toBe(cases.length);
    expect(s.byResult.fail + s.byResult.unexpected_pass).toBe(0);
  });
});
