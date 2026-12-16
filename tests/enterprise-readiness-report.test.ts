import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// KAN-181 (D-402): the enterprise readiness report must stay honest. A final acceptance criterion may only be Pass
// with linked evidence, every ticket of epic KAN-158 must be listed once, and the verdict may not say ready while any
// of the review's final acceptance criteria (A1 to A9) is not Pass.
const file = path.join(process.cwd(), "docs/engineering/enterprise-readiness-report.md");
const STATES = ["Pass", "Fail", "Open", "Blocked"] as const;

function section(text: string, heading: string): string {
  const start = text.indexOf(`\n## ${heading}`);
  if (start < 0) return "";
  const next = text.indexOf("\n## ", start + 4);
  return text.slice(start, next < 0 ? undefined : next);
}

function cell(r: string[], i: number): string {
  return r[i] ?? "";
}

function rows(block: string): string[][] {
  return block
    .split("\n")
    .filter((l) => l.startsWith("|") && !/^\|\s*-/.test(l))
    .map((l) => l.slice(1, l.lastIndexOf("|")).split(" | ").map((c) => c.trim()))
    .slice(1); // header row
}

describe("enterprise readiness report", () => {
  it("exists", () => {
    expect(fs.existsSync(file)).toBe(true);
  });

  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const criteria = rows(section(text, "1. Final acceptance criteria"));
  const byId = new Map(criteria.map((r) => [cell(r, 0), r]));

  it("lists the review's criteria A1 to A9 and KAN-181's targets B1 to B14", () => {
    const want = [...Array.from({ length: 9 }, (_, i) => `A${i + 1}`), ...Array.from({ length: 14 }, (_, i) => `B${i + 1}`)];
    expect([...byId.keys()].sort()).toEqual([...want].sort());
  });

  it("gives every criterion a known state and a Pass only with a link to its evidence", () => {
    for (const r of criteria) {
      expect(r.length, cell(r, 0)).toBe(6);
      const state = cell(r, 4);
      expect(STATES, `${cell(r, 0)} state "${state}"`).toContain(state);
      if (state === "Pass") expect(cell(r, 3) + " " + cell(r, 5), `${cell(r, 0)} passes without a link`).toMatch(/\]\((https:\/\/|[\w./-]+\.md)/);
      else expect(cell(r, 5).length, `${cell(r, 0)} says what is missing`).toBeGreaterThan(0);
    }
  });

  it("does not call the epic ready while a final acceptance criterion is not Pass", () => {
    const verdict = section(text, "Verdict");
    const allPass = criteria.filter((r) => cell(r, 0).startsWith("A")).every((r) => cell(r, 4) === "Pass");
    expect(verdict).toMatch(allPass ? /Verdict: Ready\./ : /Verdict: Not ready\./);
  });

  it("lists every ticket of the epic, KAN-159 to KAN-185, exactly once by evidence stage", () => {
    const keys = rows(section(text, "2. Tickets by evidence stage")).map((r) => /KAN-\d+/.exec(cell(r, 1))?.[0]);
    const want = Array.from({ length: 27 }, (_, i) => `KAN-${159 + i}`);
    expect([...keys].sort()).toEqual(want);
  });

  it("numbers defects and owner actions", () => {
    expect(rows(section(text, "4. Remaining defects")).every((r) => /^D\d+$/.test(cell(r, 0)))).toBe(true);
    expect(section(text, "5. Owner actions")).toMatch(/\*\*O1\./);
  });
});
