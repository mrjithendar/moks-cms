import type { DrawioModel } from "./drawio";
import { componentsOf, type InfographicSpec } from "../infographics/spec";

/**
 * Mermaid source for a draft's technical diagram (Phase 09, D-348), written deterministically from the diagram the site
 * already checked: a draw.io model (D-209) or an architecture infographic spec (D-143). Nothing new is invented: every
 * node and edge label is one the diagram has, so the Mermaid text says exactly what the drawn image says. It is an
 * editable source kept next to the .drawio file: paste it into a ```mermaid block (the site renders those,
 * MermaidBlock.tsx) or any Mermaid editor. Pure.
 */

/** Mermaid's quoted labels: no double quotes or line breaks; # and ; are entity-escaped by Mermaid itself. */
const label = (s: string) => s.replace(/\s+/g, " ").replace(/"/g, "'").trim().slice(0, 120);

/** flowchart LR (wide) or TD (tall), from the draw.io model's vertices and edges. */
export function drawioToMermaid(m: DrawioModel): string {
  const vertices = m.cells.filter((c) => c.kind === "vertex" && c.label.trim());
  const ids = new Map<string, string>();
  vertices.forEach((v, i) => ids.set(v.id, `n${i + 1}`));
  const xs = vertices.map((v) => (v.kind === "vertex" ? v.x : 0));
  const ys = vertices.map((v) => (v.kind === "vertex" ? v.y : 0));
  const wide = xs.length ? Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys) : true;
  const lines = [`flowchart ${wide ? "LR" : "TD"}`];
  if (m.name.trim()) lines.unshift(`---\ntitle: ${label(m.name)}\n---`);
  for (const v of vertices) {
    if (v.kind !== "vertex") continue;
    const shape = v.style.shape;
    const text = label(v.label);
    const node = shape === "ellipse" ? `(("${text}"))` : shape === "rhombus" ? `{"${text}"}` : shape === "cylinder" ? `[("${text}")]` : v.style.rounded ? `("${text}")` : `["${text}"]`;
    lines.push(`  ${ids.get(v.id)}${node}`);
  }
  for (const e of m.cells) {
    if (e.kind !== "edge" || !e.source || !e.target) continue;
    const a = ids.get(e.source);
    const b = ids.get(e.target);
    if (!a || !b) continue;
    const arrow = e.style.dashed ? "-.->" : "-->";
    lines.push(e.label.trim() ? `  ${a} ${arrow}|"${label(e.label)}"| ${b}` : `  ${a} ${arrow} ${b}`);
  }
  return lines.join("\n");
}

/** An architecture spec's stages as subgraphs of their components, joined in order; null for other layouts. */
export function specToMermaid(spec: Pick<InfographicSpec, "layout" | "title" | "items">): string | null {
  if (spec.layout !== "architecture" || spec.items.length < 2) return null;
  const lines = spec.title.trim() ? [`---\ntitle: ${label(spec.title)}\n---`, "flowchart LR"] : ["flowchart LR"];
  spec.items.forEach((item, i) => {
    const comps = componentsOf(item.value);
    lines.push(`  subgraph s${i + 1}["${label(item.label)}"]`);
    if (comps.length) comps.forEach((c, k) => lines.push(`    s${i + 1}c${k + 1}["${label(c)}"]`));
    else lines.push(`    s${i + 1}c1["${label(item.label)}"]`);
    lines.push("  end");
  });
  for (let i = 1; i < spec.items.length; i++) {
    const detail = spec.items[i - 1]!.detail.trim();
    lines.push(detail ? `  s${i} -->|"${label(detail)}"| s${i + 1}` : `  s${i} --> s${i + 1}`);
  }
  return lines.join("\n");
}
