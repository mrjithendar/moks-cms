import { z } from "zod";

/**
 * Infographics (D-141): structured content (a title, a few items, a source line) drawn by the web app into a PNG with
 * the site's own type and colours, so every word and number in it is exact. An image model is never asked to write
 * the text: diffusion models misspell labels and invent figures, which a technology research publication cannot ship.
 *
 * This module is pure and client-safe: the dialog edits a spec with it, the server validates, checks and renders it.
 * - A spec is one of six layouts (key numbers, process, comparison, timeline, checklist, and since D-143 architecture:
 *   stages of named components joined by arrows), a shape (landscape 16:9, portrait 4:5, square) and a theme (light or
 *   dark).
 * - Drafted from an article by a text model (lib/infographics/draft.ts), every figure in an item must appear in the
 *   article (checkFigures): an item with a number the article does not contain is dropped and the author is told. An
 *   architecture diagram's components must be named in the article (checkNames): an unknown one is left out.
 * - The alt text and the longer text equivalent are written from the spec (altFor, textEquivalent), never guessed.
 */

export const LAYOUTS = [
  { id: "stats", label: "Key numbers", description: "Two to six figures from the article, each with what it measures.", min: 2, max: 6 },
  { id: "process", label: "Process or steps", description: "The steps of a workflow, pipeline or how-to, in order.", min: 2, max: 8 },
  { id: "comparison", label: "Comparison", description: "Two options side by side, one row per criterion.", min: 2, max: 7 },
  { id: "timeline", label: "Timeline", description: "Dated events or releases, in order.", min: 2, max: 7 },
  { id: "checklist", label: "Checklist or takeaways", description: "Key points, recommendations or a checklist.", min: 2, max: 8 },
  { id: "architecture", label: "Architecture or flow", description: "Stages or groups of named components, joined by arrows in order: a request path, a pipeline, a cluster or a RAG system.", min: 2, max: 6 },
] as const;
export type LayoutId = (typeof LAYOUTS)[number]["id"];
export const LAYOUT_IDS = LAYOUTS.map((l) => l.id) as [LayoutId, ...LayoutId[]];
export const layoutOf = (id: string) => LAYOUTS.find((l) => l.id === id) ?? LAYOUTS[0];

export const SHAPES = {
  landscape: { label: "Landscape 16:9 (cover or wide figure)", width: 1600, height: 900 },
  portrait: { label: "Portrait 4:5 (in the article, social posts)", width: 1080, height: 1350 },
  square: { label: "Square 1:1 (social posts)", width: 1080, height: 1080 },
} as const;
export type ShapeId = keyof typeof SHAPES;
export const SHAPE_IDS = Object.keys(SHAPES) as [ShapeId, ...ShapeId[]];

export const THEMES = {
  light: { label: "Light", bg: "#f6f8fb", card: "#ffffff", text: "#0f172a", muted: "#475569", line: "#dbe2ea", accent: "#2559c4", accentText: "#ffffff", accentSoft: "#e3ebfa" },
  dark: { label: "Dark", bg: "#0e1013", card: "#171b21", text: "#f8fafc", muted: "#cbd5e1", line: "#2b313a", accent: "#7ea3f2", accentText: "#0e1013", accentSoft: "#1c2a45" },
} as const;
export type ThemeId = keyof typeof THEMES;
export const THEME_IDS = Object.keys(THEMES) as [ThemeId, ...ThemeId[]];

/** Character limits: what still fits the smallest shape at a readable size. The dialog's inputs use the same. */
export const LIMITS = { title: 90, subtitle: 160, header: 32, label: 48, value: 60, detail: 140, source: 140 } as const;
export const MAX_ITEMS = 8;
/** Boxes drawn per architecture stage. */
export const MAX_COMPONENTS = 4;

/** An architecture stage's components: its value split at commas, at most MAX_COMPONENTS. */
export function componentsOf(value: string): string[] {
  return value
    .split(/[,;]/)
    .map((c) => c.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, MAX_COMPONENTS);
}

/**
 * One item. Its fields mean, by layout: key numbers: value = the figure, label = what it measures, detail = context;
 * process and timeline: label = the step or the date, value = a short tag (optional), detail = what happens;
 * comparison: label = the criterion, value = the first option, detail = the second; checklist: label = the point,
 * detail = why (optional); architecture: label = the stage or group, value = its components separated by commas (at
 * most MAX_COMPONENTS, drawn as boxes), detail = what it does or passes on (optional). Stages are drawn in order, joined
 * by arrows.
 */
export type Item = { label: string; value: string; detail: string };
export type InfographicSpec = {
  layout: LayoutId;
  title: string;
  subtitle: string;
  /** Comparison only: the two options' names. */
  headers: [string, string];
  items: Item[];
  /** Where the content comes from, shown in the footer (e.g. the article's title, a report). */
  source: string;
  shape: ShapeId;
  theme: ThemeId;
};

const str = (max: number) => z.string().trim().max(max);
export const specSchema = z.object({
  layout: z.enum(LAYOUT_IDS),
  title: str(LIMITS.title).min(3, "Give the infographic a title."),
  subtitle: str(LIMITS.subtitle).default(""),
  headers: z.tuple([str(LIMITS.header), str(LIMITS.header)]).default(["", ""]),
  items: z.array(z.object({ label: str(LIMITS.label), value: str(LIMITS.value).default(""), detail: str(LIMITS.detail).default("") })).max(MAX_ITEMS),
  source: str(LIMITS.source).default(""),
  shape: z.enum(SHAPE_IDS).default("landscape"),
  theme: z.enum(THEME_IDS).default("light"),
});

/** A spec a person can save: valid, and with as many filled items as its layout needs. Returns the problems, if any. */
export function specProblems(raw: unknown): { spec: InfographicSpec | null; problems: string[] } {
  const r = specSchema.safeParse(raw);
  if (!r.success) return { spec: null, problems: r.error.issues.map((i) => `${i.path.join(".") || "spec"}: ${i.message}`) };
  const spec = { ...r.data, items: r.data.items.filter((i) => i.label || i.value || i.detail) } as InfographicSpec;
  const l = layoutOf(spec.layout);
  const problems: string[] = [];
  if (spec.items.length < l.min) problems.push(`${l.label} needs at least ${l.min} items.`);
  if (spec.items.length > l.max) problems.push(`${l.label} takes at most ${l.max} items.`);
  if (spec.items.some((i) => !i.label && !(spec.layout === "stats" && i.value))) problems.push("Every item needs a label.");
  if (spec.layout === "stats" && spec.items.some((i) => !i.value)) problems.push("Every key number needs its figure.");
  if (spec.layout === "comparison" && (!spec.headers[0] || !spec.headers[1])) problems.push("Name the two options being compared.");
  return { spec: problems.length ? null : spec, problems };
}

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Whatever a model returned, as a spec: strings trimmed and clipped to the limits, empty items dropped, at most the
 * layout's number of items. Never throws (validation for saving is specProblems).
 */
export function normaliseSpec(raw: unknown, defaults: { shape?: ShapeId; theme?: ThemeId; layout?: LayoutId } = {}): InfographicSpec {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const layout = (LAYOUT_IDS as string[]).includes(String(o.layout)) ? (o.layout as LayoutId) : (defaults.layout ?? "checklist");
  const h = Array.isArray(o.headers) ? o.headers : [];
  const items = (Array.isArray(o.items) ? o.items : [])
    .map((i) => (i && typeof i === "object" ? (i as Record<string, unknown>) : {}))
    .map((i) => ({ label: clip(i.label, LIMITS.label), value: clip(i.value, LIMITS.value), detail: clip(i.detail, LIMITS.detail) }))
    .filter((i) => i.label || i.value || i.detail)
    .slice(0, layoutOf(layout).max);
  return {
    layout,
    title: clip(o.title, LIMITS.title),
    subtitle: clip(o.subtitle, LIMITS.subtitle),
    headers: [clip(h[0], LIMITS.header), clip(h[1], LIMITS.header)],
    items,
    source: clip(o.source, LIMITS.source),
    shape: (SHAPE_IDS as string[]).includes(String(o.shape)) ? (o.shape as ShapeId) : (defaults.shape ?? "landscape"),
    theme: (THEME_IDS as string[]).includes(String(o.theme)) ? (o.theme as ThemeId) : (defaults.theme ?? "light"),
  };
}

/** A blank spec to fill in by hand (no text model needed). */
export function blankSpec(layout: LayoutId, title: string, opts: { shape?: ShapeId; theme?: ThemeId; source?: string } = {}): InfographicSpec {
  const n = layoutOf(layout).min + 1;
  return {
    layout,
    title: clip(title, LIMITS.title),
    subtitle: "",
    headers: ["", ""],
    items: Array.from({ length: n }, () => ({ label: "", value: "", detail: "" })),
    source: clip(opts.source, LIMITS.source),
    shape: opts.shape ?? "landscape",
    theme: opts.theme ?? "light",
  };
}

// --- Grounding: every figure must be the article's ------------------------------------------------------------------

/** Numbers as written, e.g. 3.5, 1,200, 40%, v1.31, 2026: digits with their decimal and thousands separators. */
const NUMBER = /\d+(?:[.,]\d+)*/g;
const canonical = (n: string) => n.replace(/,(?=\d{3}\b)/g, "");

/** The figures in a text, canonical (thousands separators dropped): "1,200 req/s at 99.9%" → ["1200", "99.9"]. */
export function figuresIn(text: string): string[] {
  return [...new Set((text.match(NUMBER) ?? []).map(canonical))];
}

/** Whether `source` contains the figure as a whole number (2 is not found in 2026, 1.2 is not found in 1.25). */
function hasFigure(source: string, figure: string): boolean {
  const re = new RegExp(`(?<![\\d.])${figure.replace(/\./g, "\\.")}(?![\\d]|\\.\\d)`);
  return re.test(source);
}

export type Dropped = { item: Item; figures: string[] };

/**
 * Keep the items whose figures all appear in the source text (the article: title, summary, body), drop the others.
 * Also lists figures in the title or subtitle the source does not contain, as warnings for the author. A spec a
 * person edits afterwards is theirs: this check runs on what a model drafted.
 */
export function checkFigures(spec: InfographicSpec, source: string): { spec: InfographicSpec; dropped: Dropped[]; warnings: string[] } {
  const text = canonicalText(source);
  const missing = (s: string) => figuresIn(s).filter((f) => !hasFigure(text, f));
  const kept: Item[] = [];
  const dropped: Dropped[] = [];
  for (const item of spec.items) {
    const figures = missing(`${item.label} ${item.value} ${item.detail}`);
    if (figures.length) dropped.push({ item, figures });
    else kept.push(item);
  }
  const head = missing(`${spec.title} ${spec.subtitle}`);
  const warnings = head.length ? [`The title or subtitle has figures the article does not contain: ${head.join(", ")}. Check them before saving.`] : [];
  return { spec: { ...spec, items: kept }, dropped, warnings };
}

const canonicalText = (s: string) => s.replace(/(\d),(?=\d{3}\b)/g, "$1");

const squash = (s: string) => s.toLowerCase().replace(/[\s\u00a0]+/g, " ").trim();

/**
 * Architecture diagrams name real parts, so a drafted one may only name what the article names (like the Visual crew's
 * checked_labels for a labelled cover): each component missing from `source` is left out of its stage, and a stage
 * left with no component and a label the article does not contain either is dropped. Other layouts are unchanged.
 */
export function checkNames(spec: InfographicSpec, source: string): { spec: InfographicSpec; warnings: string[] } {
  if (spec.layout !== "architecture") return { spec, warnings: [] };
  const text = squash(source);
  const has = (name: string) => text.includes(squash(name));
  const warnings: string[] = [];
  const items: Item[] = [];
  for (const item of spec.items) {
    const parts = componentsOf(item.value);
    const known = parts.filter(has);
    const unknown = parts.filter((p) => !has(p));
    if (unknown.length) warnings.push(`Left out ${unknown.map((u) => `“${u}”`).join(", ")} from “${item.label || "a stage"}”: not named in the article.`);
    if (!known.length && parts.length && !has(item.label)) continue;
    items.push({ ...item, value: known.join(", ") });
  }
  return { spec: { ...spec, items }, warnings };
}

/** The figures in `text` that `source` does not contain, by the same rule (also the editors' SEO suggestions, D-131). */
export function figuresMissing(text: string, source: string): string[] {
  const canonical = canonicalText(source);
  return figuresIn(text).filter((f) => !hasFigure(canonical, f));
}

// --- Text equivalents -------------------------------------------------------------------------------------------------

const NOUN: Record<LayoutId, string> = { stats: "Infographic of key numbers", process: "Process infographic", comparison: "Comparison infographic", timeline: "Timeline infographic", checklist: "Checklist infographic", architecture: "Architecture diagram" };

function itemLine(spec: InfographicSpec, i: Item, n: number): string {
  switch (spec.layout) {
    case "stats":
      return [i.value, i.label].filter(Boolean).join(" ");
    case "comparison":
      return `${i.label}: ${spec.headers[0] || "A"} ${i.value || "–"}, ${spec.headers[1] || "B"} ${i.detail || "–"}`;
    case "process":
      return `${n}. ${i.label}`;
    case "architecture":
      return componentsOf(i.value).length ? `${i.label} (${componentsOf(i.value).join(", ")})` : i.label;
    default:
      return i.label;
  }
}

/** Alt text: what the infographic is and its items, at most 300 characters (cut at a word). */
export function altFor(spec: InfographicSpec): string {
  const head = `${NOUN[spec.layout]}: ${spec.title || "untitled"}.`;
  const body = spec.items.map((i, k) => itemLine(spec, i, k + 1)).filter(Boolean).join(spec.layout === "architecture" ? " → " : "; ");
  const full = body ? `${head} ${body}.` : head;
  if (full.length <= 300) return full;
  return `${full.slice(0, 298).replace(/[\s,;:]+\S*$/, "")}…`;
}

/** The whole content as plain text, for the media library's description (a long description for screen readers). */
export function textEquivalent(spec: InfographicSpec): string {
  const lines = [spec.title, spec.subtitle, spec.layout === "comparison" ? `${spec.headers[0]} vs ${spec.headers[1]}` : ""].filter(Boolean);
  spec.items.forEach((i, k) => {
    if (spec.layout === "comparison") lines.push(`- ${i.label}: ${spec.headers[0]}: ${i.value}; ${spec.headers[1]}: ${i.detail}`);
    else if (spec.layout === "architecture") lines.push(`${k + 1}. ${[i.label, componentsOf(i.value).join(", "), i.detail].filter(Boolean).join(" — ")}${k < spec.items.length - 1 ? " →" : ""}`);
    else lines.push(`${spec.layout === "process" ? `${k + 1}.` : "-"} ${[spec.layout === "stats" ? i.value : "", i.label, spec.layout !== "stats" ? i.value : "", i.detail].filter(Boolean).join(" — ")}`);
  });
  if (spec.source) lines.push(`Source: ${spec.source}`);
  return lines.join("\n").slice(0, 1800);
}
