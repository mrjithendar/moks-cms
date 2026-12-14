import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isLabOnlyFence } from "@/lib/mdx/lab-blocks";

const { compileMdx } = await import("@/lib/mdx/compile");
const { markdownToHtml } = await import("@/lib/mdx/html");

// KAN-125: hidden setup/teardown/check blocks and regex expectations are for the lab only (docs/seo/LAB_BLOCK_MARKERS.md).
const body = [
  "Intro.",
  '```bash lab="setup"\nexport SECRET_SETUP=1\n```',
  '```bash verify="sandbox"\necho shown-step\n```',
  '```text expect="regex"\n^hidden-regex$\n```',
  '```output expect="exact"\nshown-output\n```',
  '```bash lab="check"\ntest -f hidden-check\n```',
  '```bash lab="teardown"\nrm -rf hidden-teardown\n```',
  "End.",
].join("\n\n");

describe("lab-only fences", () => {
  it("knows which fences are the lab's", () => {
    expect(isLabOnlyFence('lab="setup"')).toBe(true);
    expect(isLabOnlyFence('verify="sandbox" lab="teardown"')).toBe(true);
    expect(isLabOnlyFence('expect="regex"')).toBe(true);
    expect(isLabOnlyFence('expect="exact"')).toBe(false);
    expect(isLabOnlyFence('verify="sandbox" lab="no_run"')).toBe(false);
    expect(isLabOnlyFence(null)).toBe(false);
  });

  it("drops them from the site and the preview", async () => {
    const page = renderToStaticMarkup(createElement((await compileMdx(body)).Content));
    const preview = await markdownToHtml(body);
    for (const html of [page, preview]) {
      expect(html).toContain("shown-step");
      expect(html).toContain("shown-output");
      for (const hidden of ["SECRET_SETUP", "hidden-regex", "hidden-check", "hidden-teardown"]) expect(html).not.toContain(hidden);
    }
  });
});
