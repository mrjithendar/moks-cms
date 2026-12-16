import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// KAN-189 (D-403): the Lab transformation tracker must stay honest. Every phase from 16 to 25 has one summary row and
// one section with its Jira key, a known status, and evidence before it is called Deployed or Production verified.
const dir = path.join(process.cwd(), "docs/engineering");
const tracker = path.join(dir, "lab-transformation-progress.md");
const architecture = path.join(dir, "lab-architecture.md");
const STATUSES = [
  "Not started",
  "In progress",
  "Implemented",
  "Tested",
  "Merged",
  "Deployed",
  "Production verified",
  "Blocked",
];
const PHASES = Array.from({ length: 10 }, (_, i) => 16 + i);
const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");

function section(text: string, phase: number): string {
  const start = text.indexOf(`\n## Phase ${phase}:`);
  if (start < 0) return "";
  const next = text.indexOf("\n## ", start + 4);
  return text.slice(start, next < 0 ? undefined : next);
}

function field(block: string, name: string): string {
  return new RegExp(`^- ${name}: (.*)$`, "m").exec(block)?.[1]?.trim() ?? "";
}

describe("lab transformation tracker", () => {
  const text = read(tracker);
  const rows = text
    .split("\n")
    .filter((l) => /^\| \d\d \|/.test(l))
    .map((l) => l.slice(1, l.lastIndexOf("|")).split(" | ").map((c) => c.trim()));

  it("exists next to the architecture document", () => {
    expect(text).not.toBe("");
    expect(read(architecture)).not.toBe("");
  });

  it("has one summary row per phase 16 to 25", () => {
    expect(rows.map((r) => Number(r[0]))).toEqual(PHASES);
  });

  for (const phase of PHASES) {
    it(`phase ${phase} has a section that matches its summary row`, () => {
      const block = section(text, phase);
      expect(block).not.toBe("");
      const row = rows.find((r) => Number(r[0]) === phase) ?? [];
      const status = field(block, "Status").replace(/\.$/, "");
      expect(STATUSES).toContain(status);
      expect(row[3]).toBe(status);
      expect(field(block, "Jira")).toMatch(/^KAN-\d+/);
      expect(field(block, "Jira")).toContain(row[2] ?? "?");
      if (["Deployed", "Production verified"].includes(status)) {
        expect(field(block, "Evidence")).not.toMatch(/^None/);
        expect(row[4]).not.toBe("None");
      }
    });
  }

  it("keeps the migration matrix decisions to the four known words", () => {
    const arch = read(architecture);
    const start = arch.indexOf("\n## 5. Migration matrix");
    const block = arch.slice(start, arch.indexOf("\n## ", start + 4));
    const decisions = block
      .split("\n")
      .filter((l) => l.startsWith("|") && !/^\|\s*-/.test(l))
      .slice(1)
      .map((l) => l.slice(1, l.lastIndexOf("|")).split(" | ")[6]?.trim() ?? "")
      .filter((d) => d !== "—");
    expect(decisions.length).toBeGreaterThan(10);
    for (const d of decisions) expect(d).toMatch(/^(Keep|Refactor|Replace|Remove)\b/);
  });
});
