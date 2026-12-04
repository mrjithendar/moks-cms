import "server-only";
import type { CSSProperties, ReactNode } from "react";
import { componentsOf, layoutOf, SHAPES, THEMES, type InfographicSpec, type Item } from "./spec";

/**
 * Draw an infographic spec (lib/infographics/spec.ts) into a PNG with next/og (Satori + Resvg): the same renderer as
 * the site's social cards, so no new dependency. Only flexbox and plain text are used, in the default font; the words
 * and numbers are exactly the spec's. Characters outside Latin script (and emoji) would make next/og fetch a font from
 * the network at render time, so the drawing itself uses none (markers are shapes, not glyphs).
 */

type Theme = (typeof THEMES)[keyof typeof THEMES];
type Ctx = { t: Theme; s: number; wide: boolean };

const box = (style: CSSProperties): CSSProperties => ({ display: "flex", ...style });

function Text({ children, style }: { children: ReactNode; style: CSSProperties }) {
  return <div style={box({ ...style })}>{children}</div>;
}

/** A filled circle with a number (process) or a dot (timeline). */
function Marker({ c, n }: { c: Ctx; n?: number }) {
  const d = (n === undefined ? 22 : 52) * c.s;
  return (
    <div style={box({ width: d, height: d, minWidth: d, borderRadius: d, background: c.t.accent, color: c.t.accentText, alignItems: "center", justifyContent: "center", fontSize: 24 * c.s, fontWeight: 800 })}>
      {n === undefined ? "" : String(n)}
    </div>
  );
}

/** A check mark drawn with two borders (no glyph, so no font fetch). */
function Check({ c }: { c: Ctx }) {
  const d = 40 * c.s;
  return (
    <div style={box({ width: d, height: d, minWidth: d, borderRadius: d, background: c.t.accent, alignItems: "center", justifyContent: "center" })}>
      <div style={box({ width: 10 * c.s, height: 19 * c.s, borderRight: `${4 * c.s}px solid ${c.t.accentText}`, borderBottom: `${4 * c.s}px solid ${c.t.accentText}`, transform: "rotate(45deg)", marginTop: -4 * c.s })} />
    </div>
  );
}

function Stats({ spec, c }: { spec: InfographicSpec; c: Ctx }) {
  const n = spec.items.length;
  const cols = c.wide ? (n <= 3 ? n : Math.ceil(n / 2)) : n <= 2 ? n : 2;
  const rows = Array.from({ length: Math.ceil(n / cols) }, (_, r) => spec.items.slice(r * cols, r * cols + cols));
  const big = (rows.length > 2 ? 54 : 72) * c.s;
  return (
    <div style={box({ flexDirection: "column", justifyContent: "center", width: "100%", height: "100%" })}>
      {rows.map((row, r) => (
        <div key={r} style={box({ width: "100%", justifyContent: "center", marginTop: r ? 20 * c.s : 0 })}>
          {row.map((i, k) => (
            <div key={k} style={box({ width: `${100 / cols}%`, paddingLeft: k ? 10 * c.s : 0, paddingRight: k < cols - 1 ? 10 * c.s : 0 })}>
              <div style={box({ flexDirection: "column", width: "100%", background: c.t.card, border: `${2 * c.s}px solid ${c.t.line}`, borderTop: `${8 * c.s}px solid ${c.t.accent}`, borderRadius: 20 * c.s, padding: `${26 * c.s}px ${28 * c.s}px`, overflow: "hidden" })}>
                <Text style={{ fontSize: big, color: c.t.accent, lineHeight: 1.05, letterSpacing: -1.5 }}>{i.value}</Text>
                <Text style={{ fontSize: 27 * c.s, marginTop: 12 * c.s, lineHeight: 1.2 }}>{i.label}</Text>
                {i.detail ? <Text style={{ fontSize: 20 * c.s, color: c.t.muted, marginTop: 8 * c.s, lineHeight: 1.35 }}>{i.detail}</Text> : null}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function StepText({ i, c, timeline, size }: { i: Item; c: Ctx; timeline: boolean; size: number }) {
  return (
    <div style={box({ flexDirection: "column", minWidth: 0, width: "100%" })}>
      <Text style={{ fontSize: (timeline ? 22 : 26) * size * c.s, fontWeight: 800, color: timeline ? c.t.accent : c.t.text, lineHeight: 1.2 }}>{i.label}</Text>
      {i.value ? (
        <div style={box({ marginTop: 8 * c.s })}>
          <Text style={{ fontSize: 17 * size * c.s, fontWeight: 700, color: c.t.accent, background: c.t.accentSoft, borderRadius: 999, padding: `${4 * c.s}px ${12 * c.s}px` }}>{i.value}</Text>
        </div>
      ) : null}
      {i.detail ? <Text style={{ fontSize: 20 * size * c.s, color: timeline ? c.t.text : c.t.muted, marginTop: 8 * c.s, lineHeight: 1.3 }}>{i.detail}</Text> : null}
    </div>
  );
}

/** Process (numbered) and timeline (dots): across for a wide shape with few items, else down. */
function Steps({ spec, c, timeline }: { spec: InfographicSpec; c: Ctx; timeline: boolean }) {
  const n = spec.items.length;
  const size = n > 5 ? 0.85 : 1;
  if (c.wide && n <= 5) {
    return (
      <div style={box({ width: "100%", height: "100%", alignItems: "center" })}>
        {spec.items.map((i, k) => (
          <div key={k} style={box({ flexDirection: "column", width: `${100 / n}%`, paddingRight: 24 * c.s })}>
            <div style={box({ alignItems: "center", width: "100%", marginBottom: 22 * c.s, height: 52 * c.s })}>
              <Marker c={c} n={timeline ? undefined : k + 1} />
              {k < n - 1 ? <div style={box({ flex: 1, height: 4 * c.s, background: c.t.line, marginLeft: 12 * c.s, marginRight: -12 * c.s })} /> : null}
            </div>
            <StepText i={i} c={c} timeline={timeline} size={size} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div style={box({ flexDirection: "column", justifyContent: "center", width: "100%", height: "100%" })}>
      {spec.items.map((i, k) => (
        <div key={k} style={box({ alignItems: "stretch" })}>
          <div style={box({ flexDirection: "column", alignItems: "center", width: 60 * c.s, minWidth: 60 * c.s, marginRight: 22 * c.s })}>
            <Marker c={c} n={timeline ? undefined : k + 1} />
            {k < n - 1 ? <div style={box({ flexGrow: 1, width: 4 * c.s, background: c.t.line, marginTop: 6 * c.s, marginBottom: 6 * c.s })} /> : null}
          </div>
          <div style={box({ flexDirection: "column", flexGrow: 1, flexShrink: 1, minWidth: 0, paddingTop: timeline ? 0 : 10 * c.s, paddingBottom: (n > 5 ? 16 : 26) * c.s })}>
            <StepText i={i} c={c} timeline={timeline} size={size} />
          </div>
        </div>
      ))}
    </div>
  );
}

function Comparison({ spec, c }: { spec: InfographicSpec; c: Ctx }) {
  const n = spec.items.length;
  const fs = (n > 5 ? 20 : 23) * c.s;
  const cell = (style: CSSProperties): CSSProperties => box({ alignItems: "center", padding: `${14 * c.s}px ${20 * c.s}px`, overflow: "hidden", ...style });
  return (
    <div style={box({ flexDirection: "column", width: "100%", alignSelf: "center", border: `${2 * c.s}px solid ${c.t.line}`, borderRadius: 22 * c.s, overflow: "hidden", background: c.t.card })}>
      <div style={box({ height: 70 * c.s, minHeight: 70 * c.s })}>
        <div style={cell({ width: "30%" })} />
        <div style={cell({ width: "35%", background: c.t.accent, color: c.t.accentText, fontSize: 26 * c.s, fontWeight: 800 })}>{spec.headers[0]}</div>
        <div style={cell({ width: "35%", background: c.t.accentSoft, color: c.t.text, fontSize: 26 * c.s, fontWeight: 800 })}>{spec.headers[1]}</div>
      </div>
      {spec.items.map((i, k) => (
        <div key={k} style={box({ minHeight: (n > 5 ? 64 : 84) * c.s, borderTop: `${2 * c.s}px solid ${c.t.line}`, background: k % 2 ? c.t.bg : c.t.card })}>
          <div style={cell({ width: "30%", fontSize: fs, fontWeight: 800 })}>{i.label}</div>
          <div style={cell({ width: "35%", fontSize: fs, lineHeight: 1.25 })}>{i.value}</div>
          <div style={cell({ width: "35%", fontSize: fs, lineHeight: 1.25 })}>{i.detail}</div>
        </div>
      ))}
    </div>
  );
}

function Checklist({ spec, c }: { spec: InfographicSpec; c: Ctx }) {
  const n = spec.items.length;
  const cols = c.wide && n > 4 ? 2 : 1;
  const rows = Array.from({ length: Math.ceil(n / cols) }, (_, r) => spec.items.slice(r * cols, r * cols + cols));
  return (
    <div style={box({ flexDirection: "column", justifyContent: "center", width: "100%", height: "100%" })}>
      {rows.map((row, r) => (
        <div key={r} style={box({ width: "100%", marginTop: r ? (n > 5 ? 20 : 30) * c.s : 0 })}>
          {row.map((i, k) => (
            <div key={k} style={box({ width: `${100 / cols}%`, alignItems: "flex-start", paddingRight: 28 * c.s })}>
              <Check c={c} />
              <div style={box({ flexDirection: "column", marginLeft: 18 * c.s, flexGrow: 1, flexShrink: 1, minWidth: 0 })}>
                <Text style={{ fontSize: 27 * c.s, lineHeight: 1.2, marginTop: 4 * c.s }}>{i.label}</Text>
                {i.detail ? <Text style={{ fontSize: 20 * c.s, color: c.t.muted, marginTop: 6 * c.s, lineHeight: 1.35 }}>{i.detail}</Text> : null}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** An arrow as inline SVG (Satori draws SVG paths; it does not draw border triangles): right, or down when stacked. */
function Arrow({ c, down }: { c: Ctx; down: boolean }) {
  const len = 56 * c.s;
  const wide = 30 * c.s;
  const bar = 6 * c.s;
  const head = 20 * c.s;
  const m = wide / 2;
  const d = `M0 ${m - bar / 2} H${len - head} V0 L${len} ${m} L${len - head} ${wide} V${m + bar / 2} H0 Z`;
  return (
    <div style={box({ alignItems: "center", justifyContent: "center", width: down ? "100%" : len, minWidth: down ? 0 : len, height: down ? len : "auto", minHeight: down ? len : 0 })}>
      <svg width={down ? wide : len} height={down ? len : wide} viewBox={down ? `0 0 ${wide} ${len}` : `0 0 ${len} ${wide}`}>
        <path d={d} fill={c.t.accent} transform={down ? `rotate(90 ${wide / 2} ${wide / 2})` : undefined} />
      </svg>
    </div>
  );
}

/** One component: a rounded box with its name, exactly as written. */
function Component({ name, c, size }: { name: string; c: Ctx; size: number }) {
  return (
    <div style={box({ alignItems: "center", justifyContent: "center", background: c.t.card, border: `${2 * c.s}px solid ${c.t.line}`, borderLeft: `${6 * c.s}px solid ${c.t.accent}`, borderRadius: 12 * c.s, padding: `${12 * c.s}px ${14 * c.s}px`, fontSize: size, fontWeight: 700, lineHeight: 1.15, textAlign: "center", overflow: "hidden" })}>
      {name}
    </div>
  );
}

/**
 * Architecture or flow (D-143): each item is a stage (its label as a header), its components as boxes, and its detail
 * as a short note; stages are joined by arrows. Side by side on a wide shape, stacked otherwise, each stage as tall as
 * its content and the whole centred. The names are the spec's words only, so the diagram says exactly what the
 * article says.
 */
function Architecture({ spec, c }: { spec: InfographicSpec; c: Ctx }) {
  const n = spec.items.length;
  const down = !c.wide;
  const name = (down ? (n > 4 ? 21 : 25) : n > 4 ? 19 : n > 3 ? 22 : 27) * c.s;
  const stage = (i: Item, k: number) => {
    const parts = componentsOf(i.value);
    return (
      <div key={`s${k}`} style={box({ flexDirection: "column", flexGrow: down ? 0 : 1, flexShrink: 1, flexBasis: down ? "auto" : 0, minWidth: 0, background: c.t.accentSoft, border: `${2 * c.s}px solid ${c.t.line}`, borderRadius: 18 * c.s, padding: `${14 * c.s}px ${14 * c.s}px ${8 * c.s}px` })}>
        <Text style={{ fontSize: (n > 4 ? 17 : 20) * c.s, fontWeight: 800, color: c.t.accent, textTransform: "uppercase", letterSpacing: 1.5, lineHeight: 1.2, marginBottom: 12 * c.s }}>{i.label}</Text>
        <div style={box({ flexDirection: down ? "row" : "column", flexWrap: down ? "wrap" : "nowrap" })}>
          {(parts.length ? parts : [i.label]).map((p, j) => (
            <div key={j} style={box({ flexDirection: "column", marginBottom: 10 * c.s, marginRight: down ? 10 * c.s : 0 })}>
              <Component name={p} c={c} size={name} />
            </div>
          ))}
        </div>
        {i.detail ? <Text style={{ fontSize: (n > 4 ? 16 : 19) * c.s, color: c.t.muted, lineHeight: 1.3, marginBottom: 8 * c.s }}>{i.detail}</Text> : null}
      </div>
    );
  };
  return (
    <div style={box({ flexDirection: down ? "column" : "row", alignItems: down ? "stretch" : "center", justifyContent: "center", width: "100%", height: "100%" })}>
      {spec.items.flatMap((i, k) => [stage(i, k), ...(k < n - 1 ? [<Arrow key={`a${k}`} c={c} down={down} />] : [])])}
    </div>
  );
}

/** The infographic as a React tree for next/og. Exported for tests. */
export function Infographic({ spec, siteName }: { spec: InfographicSpec; siteName: string }) {
  const t = THEMES[spec.theme];
  const wide = spec.shape === "landscape";
  const c: Ctx = { t, s: wide ? 1 : 0.92, wide };
  const s = c.s;
  const body =
    spec.layout === "stats" ? (
      <Stats spec={spec} c={c} />
    ) : spec.layout === "comparison" ? (
      <Comparison spec={spec} c={c} />
    ) : spec.layout === "checklist" ? (
      <Checklist spec={spec} c={c} />
    ) : spec.layout === "architecture" ? (
      <Architecture spec={spec} c={c} />
    ) : (
      <Steps spec={spec} c={c} timeline={spec.layout === "timeline"} />
    );
  return (
    <div style={box({ width: "100%", height: "100%", flexDirection: "column", background: t.bg, color: t.text, padding: `${54 * s}px ${64 * s}px ${40 * s}px`, fontFamily: "sans-serif" })}>
      <div style={box({ flexDirection: "column" })}>
        <div style={box({ alignItems: "center" })}>
          <div style={box({ width: 44 * s, height: 8 * s, borderRadius: 8 * s, background: t.accent, marginRight: 14 * s })} />
          <Text style={{ fontSize: 19 * s, fontWeight: 700, color: t.accent, textTransform: "uppercase", letterSpacing: 2 }}>{layoutOf(spec.layout).label}</Text>
        </div>
        <Text style={{ fontSize: (spec.title.length > 60 ? 46 : 56) * s, fontWeight: 800, lineHeight: 1.1, letterSpacing: -1, marginTop: 16 * s }}>{spec.title}</Text>
        {spec.subtitle ? <Text style={{ fontSize: 25 * s, color: t.muted, marginTop: 12 * s, lineHeight: 1.3 }}>{spec.subtitle}</Text> : null}
      </div>
      <div style={box({ flex: 1, marginTop: 34 * s, marginBottom: 26 * s, minHeight: 0, overflow: "hidden" })}>{body}</div>
      <div style={box({ justifyContent: "space-between", alignItems: "center", borderTop: `${2 * s}px solid ${t.line}`, paddingTop: 16 * s, fontSize: 18 * s, color: t.muted })}>
        <Text style={{ maxWidth: "75%" }}>{spec.source ? `Source: ${spec.source}` : ""}</Text>
        <Text style={{ fontWeight: 700, color: t.text }}>{siteName}</Text>
      </div>
    </div>
  );
}

export class RenderError extends Error {}

/** The PNG bytes of an infographic. Throws RenderError when next/og cannot draw it. */
export async function renderInfographic(spec: InfographicSpec, siteName: string): Promise<Buffer> {
  const { ImageResponse } = await import("next/og");
  const { width, height } = SHAPES[spec.shape];
  try {
    const res = new ImageResponse(<Infographic spec={spec} siteName={siteName} />, { width, height });
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.length) throw new Error("empty image");
    return bytes;
  } catch (e) {
    throw new RenderError(`The infographic could not be drawn: ${(e as Error).message}`.slice(0, 300));
  }
}
