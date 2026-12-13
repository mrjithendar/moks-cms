/**
 * draw.io diagrams (D-209, KAN-44, lib/diagrams): the Visual crew's mxfile is checked (structure, safety, the subset
 * the site draws), kept as a canonical .drawio file that reads back to the same diagram, its labels checked against
 * the article's words, and drawn to a PNG by the site (next/og, the infographic renderer's path).
 *
 * Pure tests plus the real PNG render (next/og + sharp). The storage and the draft-images path are in
 * tests/editorial-research-drafting.test.ts.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const d = await import("@/lib/diagrams/drawio");
const { renderDrawioPng, pngScale } = await import("@/lib/diagrams/render");

export const SECTION = [
  "Why rotate",
  "In the Kubernetes cluster, traffic enters through the Ingress controller, which ends TLS with the certificate cert-manager keeps in a Secret.",
  "cert-manager asks Let's Encrypt for a new certificate before the old one expires and writes it to the Secret.",
  "The certificate is stored in PostgreSQL for the audit log.",
].join("\n\n");

/** What the crew is asked to write: boxes and arrows in the subset, labels from the section. */
export const CREW_XML = `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="app.diagrams.net">
  <diagram id="p1" name="Certificate renewal">
    <mxGraphModel dx="800" dy="600" grid="1">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        <mxCell id="cluster" value="Kubernetes cluster" style="swimlane;startSize=30;fillColor=#dae8fc;strokeColor=#6c8ebf;" vertex="1" parent="1">
          <mxGeometry x="200" y="20" width="460" height="220" as="geometry"/>
        </mxCell>
        <mxCell id="ingress" value="Ingress controller" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ffffff;" vertex="1" parent="cluster">
          <mxGeometry x="20" y="60" width="140" height="60" as="geometry"/>
        </mxCell>
        <mxCell id="secret" value="Secret" style="rounded=0;whiteSpace=wrap;" vertex="1" parent="cluster">
          <mxGeometry x="290" y="60" width="140" height="60" as="geometry"/>
        </mxCell>
        <mxCell id="cm" value="cert-manager" style="ellipse;whiteSpace=wrap;fontStyle=1;" vertex="1" parent="cluster">
          <mxGeometry x="290" y="150" width="140" height="56" as="geometry"/>
        </mxCell>
        <mxCell id="le" value="Let's Encrypt" style="rhombus;whiteSpace=wrap;fillColor=#fff2cc;strokeColor=#d6b656;" vertex="1" parent="1">
          <mxGeometry x="720" y="160" width="140" height="80" as="geometry"/>
        </mxCell>
        <mxCell id="db" value="PostgreSQL" style="shape=cylinder3;whiteSpace=wrap;" vertex="1" parent="1">
          <mxGeometry x="20" y="300" width="120" height="80" as="geometry"/>
        </mxCell>
        <mxCell id="t" value="Traffic" style="text;" vertex="1" parent="1">
          <mxGeometry x="20" y="80" width="80" height="30" as="geometry"/>
        </mxCell>
        <mxCell id="e1" value="ends TLS" style="edgeStyle=orthogonalEdgeStyle;endArrow=classic;" edge="1" parent="1" source="t" target="ingress">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e2" value="" style="endArrow=block;dashed=1;" edge="1" parent="cluster" source="cm" target="secret">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e3" value="new certificate" style="edgeStyle=orthogonalEdgeStyle;endArrow=open;startArrow=classic;" edge="1" parent="1" source="cm" target="le">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e4" value="audit log" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="secret" target="db">
          <mxGeometry relative="1" as="geometry">
            <Array as="points"><mxPoint x="560" y="280"/><mxPoint x="80" y="280"/></Array>
          </mxGeometry>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

const read = (xml: string) => {
  const r = d.readDrawio(xml);
  if (!r.ok) throw new Error(r.problems.join("\n"));
  return r.model;
};
const problems = (xml: string) => {
  const r = d.readDrawio(xml);
  return r.ok ? [] : r.problems;
};
/** A one-box file with `cell` added to the root. */
const withCell = (cell: string, box = `<mxCell id="a" value="Secret" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="120" height="60" as="geometry"/></mxCell>`) =>
  `<mxfile><diagram name="x"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${box}${cell}</root></mxGraphModel></diagram></mxfile>`;

describe("reading a draw.io file", () => {
  it("parses the structure, the subset's shapes and styles, containers and edges", () => {
    const m = read(CREW_XML);
    expect(m.name).toBe("Certificate renewal");
    const byId = Object.fromEntries(m.cells.map((c) => [c.id, c]));
    expect(m.cells.map((c) => [c.id, c.kind])).toEqual([["cluster", "vertex"], ["ingress", "vertex"], ["secret", "vertex"], ["cm", "vertex"], ["le", "vertex"], ["db", "vertex"], ["t", "vertex"], ["e1", "edge"], ["e2", "edge"], ["e3", "edge"], ["e4", "edge"]]);
    expect(byId.cluster).toMatchObject({ label: "Kubernetes cluster", style: { shape: "swimlane", startSize: 30, fill: "#dae8fc" } });
    expect(byId.ingress).toMatchObject({ parent: "cluster", style: { shape: "rectangle", rounded: true }, x: 20, y: 60, width: 140, height: 60 });
    expect(byId.cm).toMatchObject({ style: { shape: "ellipse", bold: true } });
    expect(byId.le!.kind === "vertex" && byId.le!.style.shape).toBe("rhombus");
    expect(byId.db!.kind === "vertex" && byId.db!.style.shape).toBe("cylinder");
    expect(byId.t!.kind === "vertex" && byId.t!.style.shape).toBe("text");
    expect(byId.e3).toMatchObject({ source: "cm", target: "le", style: { route: "orthogonal", endArrow: "open", startArrow: "classic" } });
    expect(byId.e2).toMatchObject({ parent: "cluster", style: { route: "straight", endArrow: "block", dashed: true } });
    expect(byId.e4).toMatchObject({ points: [{ x: 560, y: 280 }, { x: 80, y: 280 }] });
    expect(d.drawioLabels(m)).toEqual(["Kubernetes cluster", "Ingress controller", "Secret", "cert-manager", "Let's Encrypt", "PostgreSQL", "Traffic", "ends TLS", "new certificate", "audit log"]);
  });

  it("round-trips: the canonical file reads back to the same diagram, and writing it again changes nothing", () => {
    const m = read(CREW_XML);
    const file = d.writeDrawio(m);
    expect(file.startsWith("<mxfile")).toBe(true);
    expect(file).toContain('<mxCell id="0"/>');
    expect(file).toContain('<mxCell id="1" parent="0"/>');
    const again = read(file);
    expect(again).toEqual(m);
    expect(d.writeDrawio(again)).toBe(file);
  });

  it("reads a page diagrams.net saved compressed, and HTML labels as their text", () => {
    const inner = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="&lt;b&gt;Ingress&lt;/b&gt;&lt;br&gt;controller&amp;nbsp;" style="rounded=0;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="10" y="10" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel>`;
    const packed = deflateRawSync(Buffer.from(encodeURIComponent(inner))).toString("base64");
    const m = read(`<mxfile compressed="true"><diagram name="Page-1" id="x">${packed}</diagram></mxfile>`);
    expect(m.cells[0]).toMatchObject({ label: "Ingress\ncontroller" });
  });

  it("reads a file as diagrams.net saves it after an edit (HTML labels, extra style keys, points, folded bounds)", () => {
    const saved = `<mxfile host="app.diagrams.net" agent="Mozilla/5.0" version="26.0.4">
  <diagram name="Page-1" id="abc">
    <mxGraphModel dx="1100" dy="700" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="ns" value="Namespace" style="swimlane;whiteSpace=wrap;html=1;" vertex="1" parent="1">
          <mxGeometry x="40" y="40" width="300" height="160" as="geometry"><mxRectangle x="40" y="40" width="100" height="30" as="alternateBounds" /></mxGeometry>
        </mxCell>
        <mxCell id="pod" value="Pod" style="ellipse;whiteSpace=wrap;html=1;aspect=fixed;" vertex="1" parent="ns">
          <mxGeometry x="20" y="50" width="80" height="80" as="geometry" />
        </mxCell>
        <mxCell id="lbl" value="Secret" style="text;html=1;align=center;verticalAlign=middle;resizable=0;points=[];autosize=1;strokeColor=none;fillColor=none;" vertex="1" connectable="0" parent="1">
          <mxGeometry x="420" y="90" width="60" height="30" as="geometry" />
        </mxCell>
        <mxCell id="edge" value="reads" style="edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;" edge="1" parent="1" source="pod" target="lbl">
          <mxGeometry x="-0.2" relative="1" as="geometry"><mxPoint x="150" y="130" as="sourcePoint" /><mxPoint as="offset" /></mxGeometry>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;
    const m = read(saved);
    expect(m.name).toBe("Page-1");
    expect(d.drawioLabels(m)).toEqual(["Namespace", "Pod", "Secret", "reads"]);
    expect(m.cells.find((c) => c.id === "lbl")).toMatchObject({ style: { shape: "text", fill: "none", stroke: "none" } });
    expect(read(d.writeDrawio(m))).toEqual(m);
  });

  it("refuses what is not a draw.io file, with a reason", () => {
    expect(problems("")).toEqual(["The file is empty."]);
    expect(problems("<svg/>")[0]).toMatch(/must start with <mxfile>/);
    expect(problems("<mxfile><diagram/><diagram/></mxfile>")[0]).toMatch(/2 pages; keep one page/);
    expect(problems("<mxfile><diagram><mxGraphModel><root><mxCell id=\"1\" parent=\"0\"/></root></mxGraphModel></diagram></mxfile>")).toContain('The root must have the cell <mxCell id="0"/> with no parent.');
    expect(problems("<mxfile><diagram><mxGraphModel><root><mxCell id=\"0\"/></root></mxGraphModel></diagram></mxfile>")).toContain('The root must have the cell <mxCell id="1" parent="0"/>.');
    expect(problems(withCell(`<mxCell id="b" value="x" vertex="1" parent="1"/>`))).toContain('Cell b needs exactly one <mxGeometry as="geometry">.');
    expect(problems(withCell(`<mxCell id="e" edge="1" parent="1" source="a" target="nope"><mxGeometry relative="1" as="geometry"/></mxCell>`))).toContain('Cell e: its target "nope" is not a vertex in the file.');
    expect(problems(withCell(`<mxCell id="b" value="x" vertex="1" parent="zz"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))[0]).toMatch(/parent "zz" is not a layer/);
    expect(problems(withCell(`<mxCell id="b" value="x" vertex="1" parent="1"><mxGeometry width="0" height="10" as="geometry"/></mxCell>`))).toContain("Cell b needs a width and a height above 0.");
    expect(problems("<mxfile><diagram><mxGraphModel><root><mxCell id='0'/></root>")[0]).toMatch(/not valid XML/);
  });

  it("refuses unsafe XML: entities, scripts, links, images, URLs, oversize input", () => {
    expect(problems(`<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><mxfile/>`)[0]).toMatch(/DOCTYPE and entity declarations are not allowed/);
    expect(problems(withCell("", `<mxCell id="a" value="&e;" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))[0]).toMatch(/the entity &e; is not allowed/);
    expect(problems(withCell("<script>alert(1)</script>"))).toEqual(["The file contains a script."]);
    expect(problems(withCell("", `<mxCell id="a" value="&lt;img src=x onerror=alert(1)&gt;" style="html=1;" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))).toEqual(["Cell a: a <img> element in a label is not allowed."]);
    expect(problems(withCell("", `<mxCell id="a" value="&lt;a href=&quot;#&quot;&gt;x&lt;/a&gt;" style="html=1;" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))).toEqual(["Cell a: a <a> element in a label is not allowed."]);
    expect(problems(withCell("", `<mxCell id="a" value="see https://evil.example" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))).toEqual(["Cell a: links and URLs are not allowed in labels or styles."]);
    expect(problems(withCell("", `<mxCell id="a" value="x" style="shape=image;image=data:image/png,AAAA;" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))).toEqual(["Cell a: links and URLs are not allowed in labels or styles."]);
    expect(problems(withCell("", `<mxCell id="a" value="x" style="shape=image;image=img/lib/aws.svg;" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))).toEqual(["Cell a: image is not allowed (no images, icons or links).", 'Cell a: shape=image is not one the site draws (use a box, ellipse, rhombus, cylinder, text, swimlane or group).']);
    expect(problems(withCell(`<UserObject label="x" link="https://evil.example" id="u"><mxCell vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell></UserObject>`))[0]).toMatch(/links and tooltips \(<UserObject>\) are not supported/);
    expect(problems(withCell("", `<mxCell id="a" value="x" fillColor="red" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))).toEqual(["Cell a: the attribute fillColor is not supported."]);
    expect(problems(withCell("", `<mxCell id="a" value="x" style="fillColor=url(#x);" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))).toEqual(["Cell a: fillColor=url(#x) is not a #rrggbb colour."]);
    expect(problems(withCell("<![CDATA[x]]>"))[0]).toMatch(/CDATA sections are not allowed/);
    expect(problems(`<mxfile>${" ".repeat(d.DRAWIO_LIMITS.maxBytes)}</mxfile>`)[0]).toMatch(/larger than 300,000 bytes/);
  });

  it("refuses shapes and styles outside the subset the site draws, saying what to use", () => {
    expect(problems(withCell("", `<mxCell id="a" value="x" style="shape=hexagon;" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))[0]).toMatch(/shape=hexagon is not one the site draws/);
    expect(problems(withCell("", `<mxCell id="a" value="x" style="mxgraph.aws4.lambda;" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>`))[0]).toMatch(/the shape "mxgraph.aws4.lambda" is not one the site draws/);
    expect(problems(withCell(`<mxCell id="e" style="edgeStyle=entityRelationEdgeStyle;endArrow=ERmany;" edge="1" parent="1" source="a" target="a"><mxGeometry relative="1" as="geometry"/></mxCell>`))).toEqual(["Cell e: edgeStyle=entityRelationEdgeStyle is not drawn (use orthogonalEdgeStyle or none).", "Cell e: endArrow=ERmany is not drawn (use classic, block, open or none)."]);
    expect(problems(withCell(`<mxCell id="e" edge="1" parent="1" source="a" target="a"><mxGeometry relative="1" as="geometry"/></mxCell><mxCell id="l" value="label" style="edgeLabel;" vertex="1" parent="e"><mxGeometry x="-0.5" relative="1" as="geometry"/></mxCell>`))[0]).toMatch(/labels on an edge go in the edge's own value/);
  });
});

describe("what the diagram says", () => {
  it("keeps labels to the article's own words", () => {
    const m = read(CREW_XML);
    expect(d.labelsNotInText(m, SECTION)).toEqual([]);
    const invented = read(withCell("", `<mxCell id="a" value="Vault PKI engine" vertex="1" parent="1"><mxGeometry width="120" height="60" as="geometry"/></mxCell>`));
    expect(d.labelsNotInText(invented, SECTION)).toEqual(["Vault PKI engine"]);
    // Case, plurals and joining words do not matter.
    const plural = read(withCell("", `<mxCell id="a" value="Certificates to the secrets" vertex="1" parent="1"><mxGeometry width="120" height="60" as="geometry"/></mxCell>`));
    expect(d.labelsNotInText(plural, SECTION)).toEqual([]);
  });

  it("writes the text equivalent and alt text from the diagram itself", () => {
    const m = read(CREW_XML);
    const text = d.drawioText(m);
    expect(text).toContain("- Ingress controller (in Kubernetes cluster)");
    expect(text).toContain("- cert-manager → Let's Encrypt: new certificate");
    const alt = d.drawioAlt(m);
    expect(alt.startsWith("Diagram of Certificate renewal showing Kubernetes cluster, Ingress controller")).toBe(true);
    expect(alt.length).toBeLessThanOrEqual(150);
  });

  it("opens in diagrams.net through a link that carries the file", () => {
    const url = d.diagramsNetUrl("<mxfile/>", "Certificate renewal");
    expect(url.startsWith("https://app.diagrams.net/?title=Certificate%20renewal.drawio#R")).toBe(true);
    const packed = decodeURIComponent(url.split("#R")[1]!);
    expect(decodeURIComponent(inflateRawSync(Buffer.from(packed, "base64")).toString())).toBe("<mxfile/>");
  });
});

describe("drawing", () => {
  it("lays out containers, clips arrows at the shapes and wraps labels", () => {
    const m = read(CREW_XML);
    const l = d.layoutDrawio(m);
    const box = (id: string) => l.vertices.find((v) => v.v.id === id)!.box;
    // Children sit inside their container.
    expect(box("ingress").x).toBe(box("cluster").x + 20);
    expect(box("ingress").y).toBe(box("cluster").y + 60);
    // Every arrow starts and ends on a shape's outline, not at its centre.
    const e1 = l.edges.find((e) => e.e.id === "e1")!;
    expect(e1.path[e1.path.length - 1]!.x).toBeCloseTo(box("ingress").x, 0);
    // An orthogonal arrow is made of horizontal and vertical legs only.
    const e3 = l.edges.find((e) => e.e.id === "e3")!;
    for (let i = 2; i < e3.path.length - 1; i++) expect(e3.path[i]!.x === e3.path[i - 1]!.x || e3.path[i]!.y === e3.path[i - 1]!.y).toBe(true);
    expect(d.wrap("Ingress controller with a long name", 80, 12).length).toBeGreaterThan(1);
    for (const line of d.wrap("Ingress controller with a long name", 80, 12)) expect(d.textWidth(line, 12)).toBeLessThanOrEqual(80);
  });

  it("writes an SVG with every shape, arrow and label, and one without text for the PNG", () => {
    const m = read(CREW_XML);
    const svg = d.drawioSvg(m);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
    for (const t of ["<ellipse", "<polygon", "<path", "<polyline", ">Ingress controller<", ">Let&apos;s Encrypt<".replace("&apos;", "'")]) expect(svg).toContain(t);
    expect(svg).not.toMatch(/<script|href=/);
    const bare = d.drawioSvg(m, { text: false });
    expect(bare).not.toContain("<text");
  });

  it("renders a PNG from the same file", async () => {
    const m = read(CREW_XML);
    const { png, width, height } = await renderDrawioPng(m);
    const meta = await sharp(png).metadata();
    expect(meta.format).toBe("png");
    expect([meta.width, meta.height]).toEqual([width, height]);
    const l = d.layoutDrawio(m);
    expect(width).toBe(Math.round(l.width * pngScale(l.width, l.height)));
    if (process.env.DRAWIO_PNG_OUT) (await import("node:fs")).writeFileSync(process.env.DRAWIO_PNG_OUT, png);
  });
});
