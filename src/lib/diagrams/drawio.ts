import { deflateRawSync, inflateRawSync } from "node:zlib";

/**
 * draw.io files for technical diagrams (D-209, KAN-44): the Visual crew writes a diagram as mxfile XML, this module
 * checks it, keeps a safe canonical copy (the .drawio file that opens and edits in diagrams.net) and lays it out;
 * render.tsx draws that layout into the article's PNG. Pure (no I/O), so the same checks run on the crew's file and
 * on a person's edited upload.
 *
 * The site draws a subset of draw.io, and the crew is told to use only it (DRAWIO_RULES):
 * - vertices: rectangle (rounded or not), ellipse, rhombus, cylinder, text, and the containers swimlane and group;
 *   fill, stroke and font colours (hex), stroke width, dashed, font size, bold and italic;
 * - edges: straight or orthogonal, with waypoints, a label and arrowheads (classic, block, open or none).
 * Anything else (another shape, an image, a link, custom properties, a second page) is refused with a reason that says
 * what to change: nothing outside the subset is drawn wrong in silence.
 *
 * Safety: no DTD or entities (the parser refuses them before reading anything), no CDATA, no scripts, links, external
 * or embedded images, no URL anywhere in a label or style; HTML labels keep their text only; fixed size caps.
 */

/** Fixed safety caps (not editorial choices): what a diagram for one article section can need, many times over. */
export const DRAWIO_LIMITS = { maxBytes: 300_000, maxCells: 400, maxLabel: 300, maxCoord: 50_000, maxDepth: 6 } as const;
export const DRAWIO_MIME = "application/vnd.jgraph.mxfile";

export const VERTEX_SHAPES = ["rectangle", "ellipse", "rhombus", "cylinder", "text", "swimlane", "group"] as const;
export type VertexShape = (typeof VERTEX_SHAPES)[number];
export const ARROWS = ["none", "classic", "block", "open"] as const;
export type Arrow = (typeof ARROWS)[number];

export type Point = { x: number; y: number };
export type VertexStyle = {
  shape: VertexShape;
  rounded: boolean;
  fill: string | null;
  stroke: string | null;
  fontColor: string | null;
  strokeWidth: number;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  dashed: boolean;
  /** Swimlane: the height of its title band. */
  startSize: number;
};
export type EdgeStyle = { route: "straight" | "orthogonal"; stroke: string | null; fontColor: string | null; strokeWidth: number; fontSize: number; dashed: boolean; startArrow: Arrow; endArrow: Arrow };
export type Vertex = { kind: "vertex"; id: string; parent: string; label: string; style: VertexStyle; x: number; y: number; width: number; height: number };
export type Edge = { kind: "edge"; id: string; parent: string; label: string; style: EdgeStyle; source: string | null; target: string | null; sourcePoint: Point | null; targetPoint: Point | null; points: Point[] };
export type Cell = Vertex | Edge;
/** One page: its name, its extra layers (besides cell "1") and its cells in drawing order. */
export type DrawioModel = { name: string; layers: string[]; cells: Cell[] };

export type DrawioCheck = { ok: true; model: DrawioModel } | { ok: false; problems: string[] };

/** What the Visual crew is told (sent with the job, after its editable instructions; seo-agent/app/crews/visual.py). */
export const DRAWIO_RULES = [
  "- Answer with one draw.io file: <mxfile><diagram name=\"...\"><mxGraphModel><root>…</root></mxGraphModel></diagram></mxfile>, uncompressed, one page, nothing before or after it.",
  '- root starts with <mxCell id="0"/> and <mxCell id="1" parent="0"/>; every other cell has parent="1" or the id of its container.',
  '- A box is <mxCell id="..." value="..." style="..." vertex="1" parent="1"><mxGeometry x="..." y="..." width="..." height="..." as="geometry"/></mxCell>. Coordinates are whole numbers; children of a container are placed relative to it.',
  '- An arrow is <mxCell id="..." value="" style="..." edge="1" parent="1" source="<box id>" target="<box id>"><mxGeometry relative="1" as="geometry"/></mxCell>; for a bend, add <Array as="points"><mxPoint x="..." y="..."/></Array> inside mxGeometry.',
  "- Shapes (style): rounded=0 or rounded=1 (a box), ellipse, rhombus (a decision), shape=cylinder3 (a database or store), text (a free label), swimlane (a titled container: cluster, namespace, network, account) and group (an invisible container). No other shape, no image, no icon, no stencil.",
  "- Style keys the site draws: fillColor, strokeColor, fontColor (#rrggbb), strokeWidth, dashed=1, fontSize, fontStyle=1 (bold), startSize (a swimlane's title band); arrows: edgeStyle=orthogonalEdgeStyle (or none for straight), endArrow and startArrow = classic, block, open or none.",
  "- Labels are plain text (no HTML, no links, no URLs): use only the names, steps and words the article block uses, spelled as it spells them. A label the article does not contain is refused.",
  `- Keep it readable: at most about 12 boxes, one flow left to right or top to bottom, boxes at least 120 wide and 50 high, no overlapping boxes or crossing arrows. At most ${DRAWIO_LIMITS.maxCells} cells and ${DRAWIO_LIMITS.maxBytes.toLocaleString("en")} bytes.`,
];

// --- a small strict XML reader ---------------------------------------------------------------------------------------

export type XmlElement = { name: string; attrs: Record<string, string>; children: XmlElement[]; text: string };

class XmlError extends Error {}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  if (/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);)/.test(s)) throw new XmlError("a bare & in the XML");
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (_m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) throw new XmlError("a character reference is out of range");
      return String.fromCodePoint(code);
    }
    const v = ENTITIES[e];
    if (v === undefined) throw new XmlError(`the entity &${e}; is not allowed`);
    return v;
  });
}

const NAME = /^[A-Za-z_][\w.:-]*/;

/**
 * Parse XML into elements. Refuses DTDs and entity declarations (no XXE, no entity expansion), CDATA and processing
 * instructions other than the XML declaration. Not a general XML parser: enough for draw.io files, strict otherwise.
 */
export function parseXml(src: string): XmlElement {
  let i = 0;
  const n = src.length;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  if (src.charCodeAt(0) === 0xfeff) i = 1;
  while (i < n) {
    const lt = src.indexOf("<", i);
    const text = lt === -1 ? src.slice(i) : src.slice(i, lt);
    if (text.length) {
      if (stack.length) stack[stack.length - 1]!.text += decodeEntities(text);
      else if (text.trim()) throw new XmlError("text outside the root element");
    }
    if (lt === -1) break;
    i = lt;
    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      if (end === -1) throw new XmlError("an unclosed comment");
      i = end + 3;
      continue;
    }
    if (src.startsWith("<!", i)) throw new XmlError(src.startsWith("<![CDATA[", i) ? "CDATA sections are not allowed" : "DOCTYPE and entity declarations are not allowed");
    if (src.startsWith("<?", i)) {
      const end = src.indexOf("?>", i + 2);
      if (end === -1 || !/^<\?xml[\s?]/.test(src.slice(i, i + 6)) || root || stack.length) throw new XmlError("processing instructions are not allowed");
      i = end + 2;
      continue;
    }
    if (src.startsWith("</", i)) {
      const m = NAME.exec(src.slice(i + 2));
      if (!m) throw new XmlError("a malformed closing tag");
      const close = src.indexOf(">", i);
      if (close === -1 || src.slice(i + 2 + m[0].length, close).trim()) throw new XmlError("a malformed closing tag");
      const open = stack.pop();
      if (!open || open.name !== m[0]) throw new XmlError(`</${m[0]}> does not close the open element`);
      if (!stack.length) root = open;
      i = close + 1;
      continue;
    }
    const m = NAME.exec(src.slice(i + 1));
    if (!m) throw new XmlError("a malformed tag");
    if (root && !stack.length) throw new XmlError("more than one root element");
    const el: XmlElement = { name: m[0], attrs: {}, children: [], text: "" };
    i += 1 + m[0].length;
    for (;;) {
      while (i < n && /\s/.test(src[i]!)) i++;
      if (src.startsWith("/>", i)) {
        i += 2;
        if (stack.length) stack[stack.length - 1]!.children.push(el);
        else root = el;
        break;
      }
      if (src[i] === ">") {
        i += 1;
        if (stack.length) stack[stack.length - 1]!.children.push(el);
        stack.push(el);
        break;
      }
      const a = NAME.exec(src.slice(i));
      if (!a) throw new XmlError(`a malformed attribute in <${el.name}>`);
      i += a[0].length;
      while (i < n && /\s/.test(src[i]!)) i++;
      if (src[i] !== "=") throw new XmlError(`attribute ${a[0]} has no value`);
      i++;
      while (i < n && /\s/.test(src[i]!)) i++;
      const q = src[i];
      if (q !== '"' && q !== "'") throw new XmlError(`attribute ${a[0]} is not quoted`);
      const end = src.indexOf(q, i + 1);
      if (end === -1) throw new XmlError(`attribute ${a[0]} is not closed`);
      const raw = src.slice(i + 1, end);
      if (raw.includes("<")) throw new XmlError(`attribute ${a[0]} contains <`);
      if (Object.hasOwn(el.attrs, a[0])) throw new XmlError(`attribute ${a[0]} appears twice`);
      el.attrs[a[0]] = decodeEntities(raw);
      i = end + 1;
    }
    if (stack.length > 64) throw new XmlError("the XML is nested too deeply");
  }
  if (stack.length) throw new XmlError(`<${stack[stack.length - 1]!.name}> is not closed`);
  if (!root) throw new XmlError("no root element");
  return root;
}

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\n/g, "&#xa;");

// --- labels ----------------------------------------------------------------------------------------------------------

const HTML_TAGS_KEPT = new Set(["b", "i", "u", "strong", "em", "span", "font", "div", "p", "br", "sub", "sup", "ul", "ol", "li"]);
const HTML_NAMED: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** An HTML label (style html=1, what diagrams.net writes) as plain text: line breaks kept, formatting dropped. */
export function htmlLabelText(html: string): { text: string; problem: string | null } {
  const bad = /<\s*(script|style|iframe|object|embed|img|svg|a|link|meta|form|input|video|audio|math)\b/i.exec(html);
  if (bad) return { text: "", problem: `a <${bad[1]!.toLowerCase()}> element in a label` };
  for (const t of html.matchAll(/<\/?\s*([a-zA-Z][\w-]*)/g)) if (!HTML_TAGS_KEPT.has(t[1]!.toLowerCase())) return { text: "", problem: `a <${t[1]!.toLowerCase()}> element in a label` };
  const text = html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(div|p|li)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (HTML_NAMED[e] ?? m)));
  return { text: cleanLabel(text), problem: null };
}

const cleanLabel = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[\t  ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const URLISH = /(javascript|vbscript|data)\s*:|https?:\/\/|\bwww\.[a-z0-9-]+\./i;

// --- styles ----------------------------------------------------------------------------------------------------------

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function styleMap(style: string): { names: string[]; keys: Map<string, string> } {
  const names: string[] = [];
  const keys = new Map<string, string>();
  for (const part of style.split(";")) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf("=");
    if (eq === -1) names.push(p);
    else keys.set(p.slice(0, eq).trim(), p.slice(eq + 1).trim());
  }
  return { names, keys };
}

function colour(keys: Map<string, string>, key: string, problems: string[], where: string): string | null {
  const v = keys.get(key);
  if (v === undefined || v === "" || v === "default") return null;
  if (v === "none") return "none";
  if (!HEX.test(v)) {
    problems.push(`${where}: ${key}=${v.slice(0, 40)} is not a #rrggbb colour.`);
    return null;
  }
  return v.toLowerCase();
}

const num = (keys: Map<string, string>, key: string, dflt: number, min: number, max: number) => {
  const v = Number(keys.get(key));
  return keys.has(key) && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : dflt;
};

const SHAPE_NAMES: Record<string, VertexShape> = { ellipse: "ellipse", rhombus: "rhombus", swimlane: "swimlane", text: "text", group: "group", rectangle: "rectangle", rounded: "rectangle", label: "rectangle", cylinder: "cylinder", cylinder3: "cylinder" };
/** Names diagrams.net puts in a style that change nothing the site draws. */
const HARMLESS_NAMES = new Set(["html", "whiteSpace", "edgeLabel"]);

function vertexStyle(style: string, problems: string[], where: string): VertexStyle {
  const { names, keys } = styleMap(style);
  for (const k of keys.keys()) if (/^(image|imageAlign|imageVerticalAlign|imageWidth|imageHeight|link|href|stencil)$/i.test(k)) problems.push(`${where}: ${k} is not allowed (no images, icons or links).`);
  let shape: VertexShape = "rectangle";
  for (const nm of names) {
    if (SHAPE_NAMES[nm]) shape = SHAPE_NAMES[nm];
    else if (!HARMLESS_NAMES.has(nm)) problems.push(`${where}: the shape "${nm.slice(0, 60)}" is not one the site draws (use a box, ellipse, rhombus, cylinder, text, swimlane or group).`);
  }
  const sh = keys.get("shape");
  if (sh !== undefined) {
    if (SHAPE_NAMES[sh]) shape = SHAPE_NAMES[sh];
    else problems.push(`${where}: shape=${sh.slice(0, 60)} is not one the site draws (use a box, ellipse, rhombus, cylinder, text, swimlane or group).`);
  }
  const fontStyle = num(keys, "fontStyle", 0, 0, 15);
  return {
    shape,
    rounded: keys.get("rounded") === "1",
    fill: colour(keys, "fillColor", problems, where),
    stroke: colour(keys, "strokeColor", problems, where),
    fontColor: colour(keys, "fontColor", problems, where),
    strokeWidth: num(keys, "strokeWidth", 1, 0, 10),
    fontSize: num(keys, "fontSize", 12, 6, 48),
    bold: (fontStyle & 1) === 1,
    italic: (fontStyle & 2) === 2,
    dashed: keys.get("dashed") === "1",
    startSize: num(keys, "startSize", 26, 10, 200),
  };
}

const ARROW_NAMES: Record<string, Arrow> = { none: "none", "": "none", classic: "classic", classicThin: "classic", block: "block", blockThin: "block", open: "open", openThin: "open" };
const ROUTES: Record<string, EdgeStyle["route"]> = { "": "straight", none: "straight", orthogonalEdgeStyle: "orthogonal", elbowEdgeStyle: "orthogonal" };

function edgeStyle(style: string, problems: string[], where: string): EdgeStyle {
  const { names, keys } = styleMap(style);
  for (const nm of names) if (!HARMLESS_NAMES.has(nm) && nm !== "edgeStyle") problems.push(`${where}: the edge style "${nm.slice(0, 60)}" is not one the site draws.`);
  const route = ROUTES[keys.get("edgeStyle") ?? ""];
  if (!route) problems.push(`${where}: edgeStyle=${(keys.get("edgeStyle") ?? "").slice(0, 60)} is not drawn (use orthogonalEdgeStyle or none).`);
  const arrow = (k: string, dflt: Arrow): Arrow => {
    if (!keys.has(k)) return dflt;
    const a = ARROW_NAMES[keys.get(k)!];
    if (!a) problems.push(`${where}: ${k}=${keys.get(k)!.slice(0, 40)} is not drawn (use classic, block, open or none).`);
    return a ?? dflt;
  };
  return {
    route: route ?? "straight",
    stroke: colour(keys, "strokeColor", problems, where),
    fontColor: colour(keys, "fontColor", problems, where),
    strokeWidth: num(keys, "strokeWidth", 1, 0, 10),
    fontSize: num(keys, "fontSize", 11, 6, 48),
    dashed: keys.get("dashed") === "1",
    startArrow: arrow("startArrow", "none"),
    endArrow: arrow("endArrow", "classic"),
  };
}

// --- reading a file --------------------------------------------------------------------------------------------------

const CELL_ATTRS = new Set(["id", "value", "style", "parent", "vertex", "edge", "source", "target", "connectable", "collapsed", "visible"]);

/** A page's content when diagrams.net saved it compressed: base64 of raw deflate of the URI-encoded XML. */
function decompressPage(text: string): string {
  const bytes = Buffer.from(text.trim(), "base64");
  const inflated = inflateRawSync(bytes, { maxOutputLength: DRAWIO_LIMITS.maxBytes * 4 }).toString("utf8");
  return decodeURIComponent(inflated);
}

function numberAttr(el: XmlElement, key: string, problems: string[], where: string, dflt = 0): number {
  const raw = el.attrs[key];
  if (raw === undefined || raw === "") return dflt;
  const v = Number(raw);
  if (!Number.isFinite(v) || Math.abs(v) > DRAWIO_LIMITS.maxCoord) {
    problems.push(`${where}: ${key}="${raw.slice(0, 20)}" is not a number within ±${DRAWIO_LIMITS.maxCoord}.`);
    return dflt;
  }
  return Math.round(v * 100) / 100;
}

const point = (el: XmlElement, problems: string[], where: string): Point => ({ x: numberAttr(el, "x", problems, where), y: numberAttr(el, "y", problems, where) });

/**
 * Check a draw.io file and read it (pure). Structure: mxfile > one diagram > mxGraphModel > root with cells 0 and 1,
 * vertex and edge cells with geometry, every parent, source and target known. Safety and the drawn subset as above.
 * Problems are sentences a person can act on; the first 20 are returned.
 */
export function readDrawio(xml: string): DrawioCheck {
  const problems: string[] = [];
  const fail = (p: string): DrawioCheck => ({ ok: false, problems: [p] });
  if (typeof xml !== "string" || !xml.trim()) return fail("The file is empty.");
  if (Buffer.byteLength(xml, "utf8") > DRAWIO_LIMITS.maxBytes) return fail(`The file is larger than ${DRAWIO_LIMITS.maxBytes.toLocaleString("en")} bytes.`);
  if (/<\s*script\b/i.test(xml) || /(javascript|vbscript)\s*:/i.test(xml)) return fail("The file contains a script.");
  let doc: XmlElement;
  try {
    doc = parseXml(xml.trim());
  } catch (e) {
    return fail(`The file is not valid XML: ${(e as Error).message}.`);
  }
  if (doc.name !== "mxfile") return fail(`The file must start with <mxfile> (it starts with <${doc.name}>).`);
  const pages = doc.children.filter((c) => c.name === "diagram");
  if (doc.children.some((c) => c.name !== "diagram")) return fail(`<mxfile> may only contain <diagram> pages (found <${doc.children.find((c) => c.name !== "diagram")!.name}>).`);
  if (pages.length !== 1) return fail(pages.length ? `The file has ${pages.length} pages; keep one page per diagram.` : "The file has no <diagram> page.");
  const page = pages[0]!;
  let model: XmlElement | undefined;
  if (page.children.length) {
    if (page.children.length !== 1 || page.children[0]!.name !== "mxGraphModel") return fail("A <diagram> page must contain one <mxGraphModel>.");
    model = page.children[0];
  } else if (page.text.trim()) {
    try {
      const inner = decompressPage(page.text);
      if (Buffer.byteLength(inner, "utf8") > DRAWIO_LIMITS.maxBytes) return fail(`The page is larger than ${DRAWIO_LIMITS.maxBytes.toLocaleString("en")} bytes once uncompressed.`);
      if (/<\s*script\b/i.test(inner) || /(javascript|vbscript)\s*:/i.test(inner)) return fail("The file contains a script.");
      model = parseXml(inner);
    } catch (e) {
      return fail(`The compressed page could not be read: ${(e as Error).message}.`);
    }
    if (model.name !== "mxGraphModel") return fail("The compressed page is not an <mxGraphModel>.");
  }
  if (!model) return fail("The <diagram> page is empty.");
  const root = model.children.find((c) => c.name === "root");
  if (!root || model.children.length !== 1) return fail("<mxGraphModel> must contain exactly one <root>.");
  if (root.children.length > DRAWIO_LIMITS.maxCells) return fail(`The diagram has ${root.children.length} cells; at most ${DRAWIO_LIMITS.maxCells}.`);

  const ids = new Set<string>();
  const raw: XmlElement[] = [];
  for (const c of root.children) {
    if (c.name === "UserObject" || c.name === "object") {
      problems.push(`Cell ${c.attrs.id ?? "?"}: custom properties, links and tooltips (<${c.name}>) are not supported.`);
      continue;
    }
    if (c.name !== "mxCell") {
      problems.push(`<root> may only contain <mxCell> (found <${c.name}>).`);
      continue;
    }
    const id = c.attrs.id;
    if (!id || id.length > 100) {
      problems.push("Every cell needs an id (at most 100 characters).");
      continue;
    }
    if (ids.has(id)) problems.push(`Cell id "${id}" is used twice.`);
    ids.add(id);
    for (const k of Object.keys(c.attrs)) if (!CELL_ATTRS.has(k)) problems.push(`Cell ${id}: the attribute ${k} is not supported.`);
    raw.push(c);
  }
  const byId = new Map(raw.map((c) => [c.attrs.id!, c]));
  const zero = byId.get("0");
  const one = byId.get("1");
  if (!zero || zero.attrs.parent !== undefined || zero.attrs.vertex || zero.attrs.edge) problems.push('The root must have the cell <mxCell id="0"/> with no parent.');
  if (!one || one.attrs.parent !== "0" || one.attrs.vertex || one.attrs.edge) problems.push('The root must have the cell <mxCell id="1" parent="0"/>.');
  if (problems.length) return { ok: false, problems: problems.slice(0, 20) };

  const layers: string[] = [];
  const cells: Cell[] = [];
  const isLayer = (id: string) => id === "1" || layers.includes(id);
  for (const c of raw) {
    const id = c.attrs.id!;
    if (id === "0" || id === "1") continue;
    const where = `Cell ${id}`;
    const parent = c.attrs.parent;
    const vertex = c.attrs.vertex === "1";
    const edge = c.attrs.edge === "1";
    if (!vertex && !edge) {
      if (parent === "0") {
        layers.push(id);
        continue;
      }
      problems.push(`${where} is neither a vertex nor an edge.`);
      continue;
    }
    if (vertex && edge) {
      problems.push(`${where} cannot be both a vertex and an edge.`);
      continue;
    }
    if (!parent || !byId.has(parent) || parent === "0" || parent === id) {
      problems.push(`${where}: its parent "${parent ?? ""}" is not a layer or container in the file.`);
      continue;
    }
    const value = c.attrs.value ?? "";
    const styleText = c.attrs.style ?? "";
    if (URLISH.test(value) || URLISH.test(styleText)) {
      problems.push(`${where}: links and URLs are not allowed in labels or styles.`);
      continue;
    }
    let label = cleanLabel(value);
    if (/(^|;)\s*html\s*=\s*1\s*(;|$)/.test(styleText) || /<[a-zA-Z/]/.test(value)) {
      const h = htmlLabelText(value);
      if (h.problem) {
        problems.push(`${where}: ${h.problem} is not allowed.`);
        continue;
      }
      label = h.text;
    }
    if (label.length > DRAWIO_LIMITS.maxLabel) problems.push(`${where}: its label is longer than ${DRAWIO_LIMITS.maxLabel} characters.`);
    const geos = c.children.filter((g) => g.name === "mxGeometry");
    if (c.children.length !== geos.length || geos.length !== 1 || geos[0]!.attrs.as !== "geometry") {
      problems.push(`${where} needs exactly one <mxGeometry as="geometry">.`);
      continue;
    }
    const geo = geos[0]!;
    if (vertex) {
      if (!isLayer(parent) && byId.get(parent)?.attrs.vertex !== "1") {
        problems.push(`${where}: a vertex can only sit in a layer or a container${byId.get(parent)?.attrs.edge === "1" ? " (labels on an edge go in the edge's own value)" : ""}.`);
        continue;
      }
      // A collapsible container's folded size (diagrams.net writes it) is kept out: the site draws containers open.
      if (geo.children.some((g) => !(g.name === "mxRectangle" && g.attrs.as === "alternateBounds"))) problems.push(`${where}: a vertex's geometry has no points.`);
      const style = vertexStyle(styleText, problems, where);
      const width = numberAttr(geo, "width", problems, where);
      const height = numberAttr(geo, "height", problems, where);
      if (!(width > 0 && height > 0)) problems.push(`${where} needs a width and a height above 0.`);
      cells.push({ kind: "vertex", id, parent, label, style, x: numberAttr(geo, "x", problems, where), y: numberAttr(geo, "y", problems, where), width, height });
      continue;
    }
    const style = edgeStyle(styleText, problems, where);
    if (geo.attrs.relative !== "1") problems.push(`${where}: an edge's geometry must be relative="1".`);
    let sourcePoint: Point | null = null;
    let targetPoint: Point | null = null;
    let points: Point[] = [];
    for (const g of geo.children) {
      if (g.name === "mxPoint" && g.attrs.as === "sourcePoint") sourcePoint = point(g, problems, where);
      else if (g.name === "mxPoint" && g.attrs.as === "targetPoint") targetPoint = point(g, problems, where);
      else if (g.name === "Array" && g.attrs.as === "points" && g.children.every((p) => p.name === "mxPoint")) points = g.children.map((p) => point(p, problems, where));
      else if (!(g.name === "mxPoint" && g.attrs.as === "offset")) problems.push(`${where}: <${g.name}${g.attrs.as ? ` as="${g.attrs.as}"` : ""}> is not supported in an edge's geometry.`);
    }
    if (points.length > 20) problems.push(`${where} has more than 20 waypoints.`);
    const end = (k: "source" | "target", pt: Point | null) => {
      const ref = c.attrs[k];
      if (ref === undefined || ref === "") {
        if (!pt) problems.push(`${where} has no ${k}: connect it to a box, or give it a ${k}Point.`);
        return null;
      }
      if (byId.get(ref)?.attrs.vertex !== "1") {
        problems.push(`${where}: its ${k} "${ref.slice(0, 60)}" is not a vertex in the file.`);
        return null;
      }
      return ref;
    };
    cells.push({ kind: "edge", id, parent, label, style, source: end("source", sourcePoint), target: end("target", targetPoint), sourcePoint, targetPoint, points });
  }
  // Containers nested too deeply, or in a loop.
  const vertices = new Map(cells.filter((c): c is Vertex => c.kind === "vertex").map((v) => [v.id, v]));
  for (const v of vertices.values()) {
    let depth = 0;
    for (let p = v.parent; vertices.has(p); p = vertices.get(p)!.parent) {
      if (++depth > DRAWIO_LIMITS.maxDepth) {
        problems.push(`Cell ${v.id}: containers are nested more than ${DRAWIO_LIMITS.maxDepth} deep (or in a loop).`);
        break;
      }
    }
  }
  if (!vertices.size && !problems.length) problems.push("The diagram has no boxes.");
  if (problems.length) return { ok: false, problems: [...new Set(problems)].slice(0, 20) };
  const name = cleanLabel(page.attrs.name ?? "").replace(/\n/g, " ").slice(0, 120) || "Diagram";
  return { ok: true, model: { name, layers, cells } };
}

// --- writing a file --------------------------------------------------------------------------------------------------

function vertexStyleText(s: VertexStyle): string {
  const parts: string[] = [];
  if (s.shape === "ellipse" || s.shape === "rhombus" || s.shape === "swimlane" || s.shape === "text" || s.shape === "group") parts.push(s.shape);
  if (s.shape === "cylinder") parts.push("shape=cylinder3");
  if (s.shape === "rectangle" || s.shape === "swimlane") parts.push(`rounded=${s.rounded ? 1 : 0}`);
  if (s.shape === "swimlane") parts.push(`startSize=${s.startSize}`);
  parts.push("whiteSpace=wrap");
  if (s.fill) parts.push(`fillColor=${s.fill}`);
  if (s.stroke) parts.push(`strokeColor=${s.stroke}`);
  if (s.fontColor) parts.push(`fontColor=${s.fontColor}`);
  if (s.strokeWidth !== 1) parts.push(`strokeWidth=${s.strokeWidth}`);
  if (s.fontSize !== 12) parts.push(`fontSize=${s.fontSize}`);
  if (s.bold || s.italic) parts.push(`fontStyle=${(s.bold ? 1 : 0) | (s.italic ? 2 : 0)}`);
  if (s.dashed) parts.push("dashed=1");
  return `${parts.join(";")};`;
}

function edgeStyleText(s: EdgeStyle): string {
  const parts = [s.route === "orthogonal" ? "edgeStyle=orthogonalEdgeStyle" : "edgeStyle=none", "rounded=0", `endArrow=${s.endArrow}`, `startArrow=${s.startArrow}`];
  if (s.stroke) parts.push(`strokeColor=${s.stroke}`);
  if (s.fontColor) parts.push(`fontColor=${s.fontColor}`);
  if (s.strokeWidth !== 1) parts.push(`strokeWidth=${s.strokeWidth}`);
  if (s.fontSize !== 11) parts.push(`fontSize=${s.fontSize}`);
  if (s.dashed) parts.push("dashed=1");
  return `${parts.join(";")};`;
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

/**
 * The canonical .drawio file of a checked model: uncompressed, one page, only what the site draws (every style written
 * from the model, so nothing unchecked survives). Opens and edits in diagrams.net; reading it back gives the same model.
 */
export function writeDrawio(m: DrawioModel): string {
  const b = layoutBounds(m);
  const out: string[] = [
    `<mxfile host="moks-cms" type="device">`,
    `<diagram id="moks-cms-diagram" name="${escapeXml(m.name)}">`,
    `<mxGraphModel dx="0" dy="0" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${Math.max(850, Math.ceil(b.x + b.width))}" pageHeight="${Math.max(1100, Math.ceil(b.y + b.height))}" math="0" shadow="0">`,
    `<root>`,
    `<mxCell id="0"/>`,
    `<mxCell id="1" parent="0"/>`,
    ...m.layers.map((l) => `<mxCell id="${escapeXml(l)}" parent="0"/>`),
  ];
  for (const c of m.cells) {
    if (c.kind === "vertex") {
      out.push(`<mxCell id="${escapeXml(c.id)}" value="${escapeXml(c.label)}" style="${vertexStyleText(c.style)}" vertex="1" parent="${escapeXml(c.parent)}">`, `<mxGeometry x="${fmt(c.x)}" y="${fmt(c.y)}" width="${fmt(c.width)}" height="${fmt(c.height)}" as="geometry"/>`, `</mxCell>`);
      continue;
    }
    const ends = `${c.source ? ` source="${escapeXml(c.source)}"` : ""}${c.target ? ` target="${escapeXml(c.target)}"` : ""}`;
    out.push(`<mxCell id="${escapeXml(c.id)}" value="${escapeXml(c.label)}" style="${edgeStyleText(c.style)}" edge="1" parent="${escapeXml(c.parent)}"${ends}>`, `<mxGeometry relative="1" as="geometry">`);
    if (c.sourcePoint) out.push(`<mxPoint x="${fmt(c.sourcePoint.x)}" y="${fmt(c.sourcePoint.y)}" as="sourcePoint"/>`);
    if (c.targetPoint) out.push(`<mxPoint x="${fmt(c.targetPoint.x)}" y="${fmt(c.targetPoint.y)}" as="targetPoint"/>`);
    if (c.points.length) out.push(`<Array as="points">`, ...c.points.map((p) => `<mxPoint x="${fmt(p.x)}" y="${fmt(p.y)}"/>`), `</Array>`);
    out.push(`</mxGeometry>`, `</mxCell>`);
  }
  out.push(`</root>`, `</mxGraphModel>`, `</diagram>`, `</mxfile>`);
  return `${out.join("\n")}\n`;
}

/** A link that opens a copy of the file in diagrams.net (the file travels in the link's #fragment, never to a server). */
export function diagramsNetUrl(xml: string, title: string): string {
  // diagrams.net's own "Export as URL": #R + the page compressed as Graph.compress does (raw deflate of the URI-encoded
  // XML, base64), URI-encoded.
  const compressed = deflateRawSync(Buffer.from(encodeURIComponent(xml), "utf8")).toString("base64");
  return `https://app.diagrams.net/?title=${encodeURIComponent(`${title}.drawio`)}#R${encodeURIComponent(compressed)}`;
}

// --- what the diagram says -------------------------------------------------------------------------------------------

/** Every label in drawing order (vertices, then edges), without empty ones. */
export function drawioLabels(m: DrawioModel): string[] {
  return m.cells.map((c) => c.label.replace(/\s+/g, " ").trim()).filter(Boolean);
}

const STOP = new Set(["a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "with", "by", "from", "via", "at", "as", "is", "are", "per", "into", "then", "its", "it", "be", "s"]);
// Words split at every other character, as the article's plain text has them ("on-call" is "on call" there).
const tokens = (s: string) => s.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The labels whose words the article does not contain (pure): every word of a label, apart from a few joining words,
 * must be in `source` (case and a plural "s" aside). So the diagram names only what the article names.
 */
export function labelsNotInText(m: DrawioModel, source: string): string[] {
  const words = new Set(tokens(source));
  const has = (w: string) => words.has(w) || words.has(`${w}s`) || (w.endsWith("s") && words.has(w.slice(0, -1))) || words.has(`${w}es`);
  return [...new Set(drawioLabels(m).filter((l) => tokens(l).some((w) => !STOP.has(w) && !has(w))))];
}

const vertexById = (m: DrawioModel) => new Map(m.cells.filter((c): c is Vertex => c.kind === "vertex").map((v) => [v.id, v]));

/** The diagram in words: its parts, then each arrow (the media library description and the auditor's reference). */
export function drawioText(m: DrawioModel, title = m.name): string {
  const vs = vertexById(m);
  const name = (id: string | null) => (id ? vs.get(id)?.label.replace(/\s+/g, " ") || "an unlabelled part" : "a free end");
  const parts = m.cells.filter((c): c is Vertex => c.kind === "vertex" && c.label.trim() !== "").map((v) => `- ${v.label.replace(/\s+/g, " ")}${vs.has(v.parent) && vs.get(v.parent)!.label ? ` (in ${vs.get(v.parent)!.label.replace(/\s+/g, " ")})` : ""}`);
  const arrows = m.cells.filter((c): c is Edge => c.kind === "edge").map((e) => `- ${name(e.source)} → ${name(e.target)}${e.label ? `: ${e.label.replace(/\s+/g, " ")}` : ""}`);
  return [title, "", "Parts:", ...parts, ...(arrows.length ? ["", "Arrows:", ...arrows] : [])].join("\n");
}

/** Alt text from the diagram itself: its title and its first parts, short enough for a screen reader. */
export function drawioAlt(m: DrawioModel, title = m.name): string {
  const parts = m.cells.filter((c): c is Vertex => c.kind === "vertex" && c.style.shape !== "group" && c.label.trim() !== "").map((v) => v.label.replace(/\s+/g, " "));
  let alt = `Diagram of ${title}`;
  if (parts.length) {
    const shown: string[] = [];
    for (const p of parts) {
      const next = `${alt} showing ${[...shown, p].join(", ")}${parts.length > shown.length + 1 ? " and more" : ""}`;
      if (next.length > 140) break;
      shown.push(p);
    }
    if (shown.length) alt = `${alt} showing ${shown.join(", ")}${parts.length > shown.length ? " and more" : ""}`;
  }
  return alt.slice(0, 150);
}

// --- layout ----------------------------------------------------------------------------------------------------------

export type Box = { x: number; y: number; width: number; height: number };
export type LaidVertex = { v: Vertex; box: Box };
export type TextBlock = { lines: string[]; x: number; y: number; width: number; fontSize: number; color: string; bold: boolean; italic: boolean; lineHeight: number; background: boolean };
export type LaidEdge = { e: Edge; path: Point[]; label: TextBlock | null };
export type Layout = { width: number; height: number; offset: Point; vertices: LaidVertex[]; edges: LaidEdge[]; texts: TextBlock[] };

const PAD = 24;

function absolute(m: DrawioModel): Map<string, Box> {
  const vs = vertexById(m);
  const out = new Map<string, Box>();
  const at = (id: string, depth = 0): Point => {
    const v = vs.get(id);
    if (!v || depth > DRAWIO_LIMITS.maxDepth) return { x: 0, y: 0 };
    const p = at(v.parent, depth + 1);
    return { x: p.x + v.x, y: p.y + v.y };
  };
  for (const v of vs.values()) {
    const p = at(v.id);
    out.set(v.id, { x: p.x, y: p.y, width: v.width, height: v.height });
  }
  return out;
}

/** Where a ray from the centre of `v` towards `to` leaves its shape. */
function clip(box: Box, shape: VertexShape, to: Point): Point {
  const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const dx = to.x - c.x;
  const dy = to.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const hw = box.width / 2;
  const hh = box.height / 2;
  let t: number;
  if (shape === "ellipse") t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
  else if (shape === "rhombus") t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  else t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  if (t >= 1) return c;
  return { x: c.x + dx * t, y: c.y + dy * t };
}

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

function edgePath(e: Edge, boxes: Map<string, Box>, shapes: Map<string, VertexShape>, parentAt: Point): Point[] {
  const waypoints = e.points.map((p) => ({ x: p.x + parentAt.x, y: p.y + parentAt.y }));
  const sBox = e.source ? boxes.get(e.source) : undefined;
  const tBox = e.target ? boxes.get(e.target) : undefined;
  const sFree = e.sourcePoint ? { x: e.sourcePoint.x + parentAt.x, y: e.sourcePoint.y + parentAt.y } : null;
  const tFree = e.targetPoint ? { x: e.targetPoint.x + parentAt.x, y: e.targetPoint.y + parentAt.y } : null;
  const s0 = sBox ? centre(sBox) : sFree ?? { x: 0, y: 0 };
  const t0 = tBox ? centre(tBox) : tFree ?? s0;
  let inner = waypoints;
  if (e.style.route === "orthogonal" && !waypoints.length && sBox && tBox) {
    const overlapX = Math.min(sBox.x + sBox.width, tBox.x + tBox.width) - Math.max(sBox.x, tBox.x);
    const overlapY = Math.min(sBox.y + sBox.height, tBox.y + tBox.height) - Math.max(sBox.y, tBox.y);
    if (overlapX > 10 && overlapY <= 0) {
      const x = Math.max(sBox.x, tBox.x) + overlapX / 2;
      return [{ x, y: sBox.y < tBox.y ? sBox.y + sBox.height : sBox.y }, { x, y: sBox.y < tBox.y ? tBox.y : tBox.y + tBox.height }];
    }
    if (overlapY > 10 && overlapX <= 0) {
      const y = Math.max(sBox.y, tBox.y) + overlapY / 2;
      return [{ x: sBox.x < tBox.x ? sBox.x + sBox.width : sBox.x, y }, { x: sBox.x < tBox.x ? tBox.x : tBox.x + tBox.width, y }];
    }
    const dx = t0.x - s0.x;
    const dy = t0.y - s0.y;
    inner = Math.abs(dx) >= Math.abs(dy) ? [{ x: s0.x + dx / 2, y: s0.y }, { x: s0.x + dx / 2, y: t0.y }] : [{ x: s0.x, y: s0.y + dy / 2 }, { x: t0.x, y: s0.y + dy / 2 }];
  } else if (e.style.route === "orthogonal" && waypoints.length) {
    // Each leg between waypoints is drawn as a horizontal and a vertical line.
    const legs: Point[] = [];
    let prev = s0;
    for (const w of [...waypoints]) {
      if (prev.x !== w.x && prev.y !== w.y) legs.push({ x: w.x, y: prev.y });
      legs.push(w);
      prev = w;
    }
    if (prev.x !== t0.x && prev.y !== t0.y) legs.push({ x: prev.x, y: t0.y });
    inner = legs;
  }
  const first = inner[0] ?? t0;
  const last = inner[inner.length - 1] ?? s0;
  const start = sBox ? clip(sBox, shapes.get(e.source!) ?? "rectangle", first) : s0;
  const end = tBox ? clip(tBox, shapes.get(e.target!) ?? "rectangle", last) : t0;
  return [start, ...inner, end];
}

/** Approximate advance of a character in em (the sans-serif the PNG uses); wrapping and the SVG both use it. */
function charEm(ch: string): number {
  if (/[iljtf.,:;'|!I1 ]/.test(ch)) return 0.3;
  if (/[mwMW@]/.test(ch)) return 0.85;
  if (/[A-Z0-9]/.test(ch)) return 0.65;
  return 0.54;
}
export const textWidth = (s: string, size: number) => [...s].reduce((w, ch) => w + charEm(ch), 0) * size;

/** Break a label into lines no wider than `width` (words longer than a line are cut). */
export function wrap(text: string, width: number, size: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ").filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      line = "";
      if (textWidth(word, size) <= width) {
        line = word;
        continue;
      }
      // A single word wider than the line: cut it.
      for (const ch of word) {
        if (line && textWidth(line + ch, size) > width) {
          out.push(line);
          line = "";
        }
        line += ch;
      }
    }
    out.push(line);
  }
  while (out.length > 1 && out[out.length - 1] === "") out.pop();
  return out;
}

const DEFAULT_TEXT = "#1f2937";

function pathMidpoint(path: Point[]): Point {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y);
  let half = total / 2;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (half <= len && len > 0) return { x: a.x + ((b.x - a.x) * half) / len, y: a.y + ((b.y - a.y) * half) / len };
    half -= len;
  }
  return path[0] ?? { x: 0, y: 0 };
}

function layoutBounds(m: DrawioModel): Box {
  const l = rawLayout(m);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const v of l.vertices) {
    add(v.box.x, v.box.y);
    add(v.box.x + v.box.width, v.box.y + v.box.height);
  }
  for (const e of l.edges) for (const p of e.path) add(p.x, p.y);
  for (const t of l.texts) {
    const w = Math.max(...t.lines.map((s) => textWidth(s, t.fontSize)));
    add(t.x + t.width / 2 - w / 2, t.y);
    add(t.x + t.width / 2 + w / 2, t.y + t.lines.length * t.lineHeight);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 1, height: 1 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function rawLayout(m: DrawioModel): { vertices: LaidVertex[]; edges: LaidEdge[]; texts: TextBlock[] } {
  const boxes = absolute(m);
  const shapes = new Map(m.cells.filter((c): c is Vertex => c.kind === "vertex").map((v) => [v.id, v.style.shape]));
  const vertices: LaidVertex[] = [];
  const edges: LaidEdge[] = [];
  const texts: TextBlock[] = [];
  for (const c of m.cells) {
    if (c.kind === "vertex") {
      const box = boxes.get(c.id)!;
      vertices.push({ v: c, box });
      if (!c.label || c.style.shape === "group") continue;
      const size = c.style.fontSize;
      const lh = Math.round(size * 1.25);
      const swim = c.style.shape === "swimlane";
      const inner = c.style.shape === "rhombus" ? box.width * 0.62 : c.style.shape === "ellipse" ? box.width * 0.75 : box.width - 8;
      const lines = wrap(c.label, Math.max(20, inner), size);
      const area = swim ? { y: box.y, height: Math.min(c.style.startSize, box.height) } : c.style.shape === "cylinder" ? { y: box.y + Math.min(15, box.height * 0.15), height: box.height - Math.min(15, box.height * 0.15) } : { y: box.y, height: box.height };
      const y = area.y + Math.max(0, (area.height - lines.length * lh) / 2);
      texts.push({ lines, x: box.x, y, width: box.width, fontSize: size, color: c.style.fontColor && c.style.fontColor !== "none" ? c.style.fontColor : DEFAULT_TEXT, bold: c.style.bold || swim, italic: c.style.italic, lineHeight: lh, background: false });
      continue;
    }
    const parentAt = boxes.get(c.parent) ?? { x: 0, y: 0 };
    const path = edgePath(c, boxes, shapes, parentAt);
    let label: TextBlock | null = null;
    if (c.label) {
      const size = c.style.fontSize;
      const lh = Math.round(size * 1.25);
      const lines = wrap(c.label, 160, size);
      const w = Math.max(...lines.map((s) => textWidth(s, size))) + 8;
      const mid = pathMidpoint(path);
      label = { lines, x: mid.x - w / 2, y: mid.y - (lines.length * lh) / 2, width: w, fontSize: size, color: c.style.fontColor && c.style.fontColor !== "none" ? c.style.fontColor : DEFAULT_TEXT, bold: false, italic: false, lineHeight: lh, background: true };
    }
    edges.push({ e: c, path, label });
  }
  return { vertices, edges, texts };
}

/** The whole drawing in page coordinates, shifted so it starts at (PAD, PAD). */
export function layoutDrawio(m: DrawioModel): Layout {
  const raw = rawLayout(m);
  const b = layoutBounds(m);
  const dx = PAD - b.x;
  const dy = PAD - b.y;
  const mv = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  const mt = (t: TextBlock): TextBlock => ({ ...t, x: t.x + dx, y: t.y + dy });
  return {
    width: Math.ceil(b.width + 2 * PAD),
    height: Math.ceil(b.height + 2 * PAD),
    offset: { x: dx, y: dy },
    vertices: raw.vertices.map((v) => ({ v: v.v, box: { ...v.box, x: v.box.x + dx, y: v.box.y + dy } })),
    edges: raw.edges.map((e) => ({ e: e.e, path: e.path.map(mv), label: e.label ? mt(e.label) : null })),
    texts: [...raw.texts.map(mt), ...raw.edges.flatMap((e) => (e.label ? [mt(e.label)] : []))],
  };
}

// --- SVG -------------------------------------------------------------------------------------------------------------

const DEFAULT_FILL = "#ffffff";
const DEFAULT_STROKE = "#374151";
const paint = (c: string | null, dflt: string) => (c === null ? dflt : c);
const f2 = (n: number) => String(Math.round(n * 10) / 10);

function shapeSvg({ v, box }: LaidVertex): string {
  const s = v.style;
  if (s.shape === "group" || s.shape === "text") return "";
  const fill = paint(s.fill, DEFAULT_FILL);
  const stroke = paint(s.stroke, DEFAULT_STROKE);
  const common = `fill="${fill}" stroke="${stroke}" stroke-width="${s.strokeWidth}"${s.dashed ? ' stroke-dasharray="6 4"' : ""}`;
  const { x, y, width: w, height: h } = box;
  switch (s.shape) {
    case "ellipse":
      return `<ellipse cx="${f2(x + w / 2)}" cy="${f2(y + h / 2)}" rx="${f2(w / 2)}" ry="${f2(h / 2)}" ${common}/>`;
    case "rhombus":
      return `<polygon points="${f2(x + w / 2)},${f2(y)} ${f2(x + w)},${f2(y + h / 2)} ${f2(x + w / 2)},${f2(y + h)} ${f2(x)},${f2(y + h / 2)}" ${common}/>`;
    case "cylinder": {
      const ry = Math.min(15, h * 0.15);
      return `<path d="M${f2(x)},${f2(y + ry)} A${f2(w / 2)},${f2(ry)} 0 0 1 ${f2(x + w)},${f2(y + ry)} L${f2(x + w)},${f2(y + h - ry)} A${f2(w / 2)},${f2(ry)} 0 0 1 ${f2(x)},${f2(y + h - ry)} Z" ${common}/><path d="M${f2(x)},${f2(y + ry)} A${f2(w / 2)},${f2(ry)} 0 0 0 ${f2(x + w)},${f2(y + ry)}" fill="none" stroke="${stroke}" stroke-width="${s.strokeWidth}"/>`;
    }
    case "swimlane": {
      const head = Math.min(s.startSize, h);
      const r = s.rounded ? Math.min(10, w * 0.1) : 0;
      return `<rect x="${f2(x)}" y="${f2(y)}" width="${f2(w)}" height="${f2(h)}" rx="${r}" fill="${paint(null, DEFAULT_FILL)}" stroke="${stroke}" stroke-width="${s.strokeWidth}"${s.dashed ? ' stroke-dasharray="6 4"' : ""}/><rect x="${f2(x)}" y="${f2(y)}" width="${f2(w)}" height="${f2(head)}" rx="${r}" ${common}/>`;
    }
    default: {
      const r = s.rounded ? Math.min(w, h) * 0.15 : 0;
      return `<rect x="${f2(x)}" y="${f2(y)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(r)}" ${common}/>`;
    }
  }
}

function arrowHead(tip: Point, from: Point, kind: Arrow, stroke: string, width: number): string {
  if (kind === "none") return "";
  const len = Math.hypot(tip.x - from.x, tip.y - from.y) || 1;
  const ux = (tip.x - from.x) / len;
  const uy = (tip.y - from.y) / len;
  const size = 8 + 2 * width;
  const half = size * 0.45;
  const base = { x: tip.x - ux * size, y: tip.y - uy * size };
  const l = { x: base.x - uy * half, y: base.y + ux * half };
  const r = { x: base.x + uy * half, y: base.y - ux * half };
  if (kind === "open") return `<polyline points="${f2(l.x)},${f2(l.y)} ${f2(tip.x)},${f2(tip.y)} ${f2(r.x)},${f2(r.y)}" fill="none" stroke="${stroke}" stroke-width="${width}"/>`;
  const notch = kind === "classic" ? { x: tip.x - ux * size * 0.7, y: tip.y - uy * size * 0.7 } : base;
  return `<polygon points="${f2(tip.x)},${f2(tip.y)} ${f2(l.x)},${f2(l.y)} ${f2(notch.x)},${f2(notch.y)} ${f2(r.x)},${f2(r.y)}" fill="${stroke}" stroke="${stroke}" stroke-width="1"/>`;
}

function edgeSvg({ e, path, label }: LaidEdge): string {
  const stroke = paint(e.style.stroke, DEFAULT_STROKE);
  if (path.length < 2 || stroke === "none") return "";
  const w = Math.max(1, e.style.strokeWidth);
  // The line stops where an arrowhead starts, so a thick line does not poke through the tip.
  const trim = (tip: Point, from: Point, kind: Arrow) => {
    if (kind === "none" || kind === "open") return tip;
    const len = Math.hypot(tip.x - from.x, tip.y - from.y) || 1;
    const cut = Math.min(len, (8 + 2 * w) * 0.6);
    return { x: tip.x - ((tip.x - from.x) / len) * cut, y: tip.y - ((tip.y - from.y) / len) * cut };
  };
  const pts = [...path];
  const end = pts.length - 1;
  pts[end] = trim(path[end]!, path[end - 1]!, e.style.endArrow);
  pts[0] = trim(path[0]!, path[1]!, e.style.startArrow);
  const line = `<polyline points="${pts.map((p) => `${f2(p.x)},${f2(p.y)}`).join(" ")}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linejoin="round"${e.style.dashed ? ' stroke-dasharray="6 4"' : ""}/>`;
  const heads = arrowHead(path[end]!, path[end - 1]!, e.style.endArrow, stroke, w) + arrowHead(path[0]!, path[1]!, e.style.startArrow, stroke, w);
  const bg = label ? `<rect x="${f2(label.x)}" y="${f2(label.y - 2)}" width="${f2(label.width)}" height="${f2(label.lines.length * label.lineHeight + 4)}" fill="#ffffff" stroke="none"/>` : "";
  return line + heads + bg;
}

export const DIAGRAM_FONT = "Geist, Inter, Helvetica, Arial, sans-serif";

function textSvg(t: TextBlock): string {
  const cx = t.x + t.width / 2;
  return t.lines
    .map((line, i) => `<text x="${f2(cx)}" y="${f2(t.y + i * t.lineHeight + t.fontSize)}" text-anchor="middle" font-family="${DIAGRAM_FONT}" font-size="${t.fontSize}" fill="${t.color}"${t.bold ? ' font-weight="bold"' : ""}${t.italic ? ' font-style="italic"' : ""}>${escapeXml(line)}</text>`)
    .join("");
}

/**
 * The diagram as a standalone SVG (pure): shapes, then edges, then every label. `text: false` leaves the labels out:
 * the PNG draws them itself (render.tsx), so no font has to be installed for the image to have words.
 */
export function drawioSvg(m: DrawioModel, opts: { text?: boolean; layout?: Layout } = {}): string {
  const l = opts.layout ?? layoutDrawio(m);
  const body = [
    `<rect x="0" y="0" width="${l.width}" height="${l.height}" fill="#ffffff"/>`,
    ...l.vertices.map(shapeSvg),
    ...l.edges.map(edgeSvg),
    ...(opts.text === false ? [] : l.texts.map(textSvg)),
  ].join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${l.width}" height="${l.height}" viewBox="0 0 ${l.width} ${l.height}">${body}</svg>`;
}
