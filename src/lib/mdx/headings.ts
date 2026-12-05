import type { Element, Root } from "hast";
import { toString } from "hast-util-to-string";
import { visit } from "unist-util-visit";

export type Heading = { id: string; text: string; level: 2 | 3 };

/** Rehype plugin: after rehype-slug, record h2/h3 ids and text for the table of contents. */
export function collectHeadings(into: Heading[]) {
  return () => (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if ((node.tagName === "h2" || node.tagName === "h3") && typeof node.properties.id === "string") {
        into.push({ id: node.properties.id, text: toString(node), level: node.tagName === "h2" ? 2 : 3 });
      }
    });
  };
}

/** MDX bodies may use "#"; the page owns the only h1, so demote it before ids and the TOC are built. */
export function demoteH1() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (node.tagName === "h1") node.tagName = "h2";
    });
  };
}

/**
 * Rehype plugin, after collectHeadings (so the TOC text stays clean): a "#" link at the end of every h2/h3 with an id,
 * so a reader can link to a section. It is shown on hover and keyboard focus (globals.css `.heading-anchor`), and its
 * accessible name says what it does instead of reading "#".
 */
export function headingAnchors() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if ((node.tagName !== "h2" && node.tagName !== "h3") || typeof node.properties.id !== "string") return;
      node.children.push({
        type: "element",
        tagName: "a",
        properties: { href: `#${node.properties.id}`, className: ["heading-anchor"], ariaLabel: `Link to the section ${toString(node)}` },
        children: [{ type: "text", value: "#" }],
      });
    });
  };
}
