// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** SEO loads its own unlayered utilities. Check they preserve the sidebar's desktop overrides. */
const SEO_CSS = path.resolve(__dirname, "../src/app/admin/(growth)/seo.css");

async function compileSeoCss(): Promise<string> {
  const { compile } = await import("@tailwindcss/node");
  const { Scanner } = await import("@tailwindcss/oxide");
  const c = await compile(fs.readFileSync(SEO_CSS, "utf8"), { base: path.dirname(SEO_CSS), onDependency() {} });
  return c.build(new Scanner({ sources: c.sources }).scan());
}

const at = (css: string, cls: string) => css.search(new RegExp(`(^|\\n)\\s*${cls.replace(/[\\.:[\]/]/g, (m) => `\\${m}`)}\\s*\\{`));

describe("seo.css covers everything rendered on SEO admin pages", () => {
  it("has the admin shell's responsive overrides after the base utilities they override", async () => {
    const css = await compileSeoCss();
    const pairs: [string, string][] = [
      [".flex", ".md\\:hidden"],
      [".hidden", ".md\\:block"],
      [".fixed", ".md\\:static"],
      [".border-b", ".md\\:border-b-0"],
    ];
    for (const [base, override] of pairs) {
      expect(at(css, base), base).toBeGreaterThanOrEqual(0);
      expect(at(css, override), `${override} must be in seo.css (else ${base} wins on desktop)`).toBeGreaterThan(at(css, base));
    }
  }, 60_000);
});
