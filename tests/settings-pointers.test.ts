import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Admin redesign clean-up (Phase 8): the Phase 1 plan found pages pointing to a "Settings → Data sources" page that no
 * longer exists (split by D-154: Google properties to Search Console & GA4, DataForSEO to Integrations, X topic spikes
 * to Editorial settings). No text shown in the admin, error message or user guide line may send someone there again.
 */
const SRC = path.resolve(import.meta.dirname, "../src");
function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return files(full);
    return /\.(ts|tsx)$/.test(e.name) ? [full] : [];
  });
}

describe("no pointers to the old Data sources settings page", () => {
  it("is never named as a place to go", () => {
    const stale = /Settings → Data sources|Data sources → (Google|X|DataForSEO)|\(Data sources\)/;
    const hits = files(SRC).flatMap((f) =>
      fs.readFileSync(f, "utf8").split("\n").flatMap((line, i) => (stale.test(line) ? [`${path.relative(SRC, f)}:${i + 1}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});
