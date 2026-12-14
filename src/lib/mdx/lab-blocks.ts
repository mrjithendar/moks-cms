import type { Code, Root } from "mdast";
import { SKIP, visit } from "unist-util-visit";

/**
 * KAN-125: blocks only the lab reads (docs/seo/LAB_BLOCK_MARKERS.md) never reach readers. The seo-agent removes them
 * when it checks a draft, but a body it could not rewrite (an article pushed from Git that someone edited during the
 * check) still has them, so the renderer drops them too: hidden setup, teardown and check blocks (`lab="setup"` …)
 * and regex expectations (`expect="regex"`).
 */
const HIDDEN_RE = /\blab\s*=\s*"[^"]*\b(?:setup|teardown|check)\b[^"]*"/;
const REGEX_EXPECT_RE = /\bexpect\s*=\s*"\s*regex\s*"/i;

export function isLabOnlyFence(meta: string | null | undefined): boolean {
  const m = meta ?? "";
  return HIDDEN_RE.test(m) || REGEX_EXPECT_RE.test(m);
}

export function remarkLabOnlyBlocks() {
  return (tree: Root) => {
    visit(tree, "code", (node: Code, index, parent) => {
      if (!parent || index === undefined || !isLabOnlyFence(node.meta)) return;
      parent.children.splice(index, 1);
      return [SKIP, index];
    });
  };
}
