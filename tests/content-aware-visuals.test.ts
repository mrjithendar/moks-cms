/**
 * Phase 09, D-348 (pure parts): which sections need a visual, the fake-evidence guard, the Mermaid source written from a
 * checked diagram, the perceptual fingerprint behind duplicate detection, and the cover/provenance/reviewer decisions.
 * The database paths (regenerate, stale jobs, a person's choice, reviewer holds, duplicates across articles, cost) are in
 * tests/editorial-research-drafting.test.ts.
 */
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { isFramingHeading, visualNeed } from "@/lib/editorial/visual-need";
import { drawioToMermaid, specToMermaid } from "@/lib/diagrams/mermaid";
import { readDrawio } from "@/lib/diagrams/drawio";
import { evidenceImageIssue, fakeEvidence, fakeEvidenceInArticleWords, fakeEvidenceRequest, isSiteTemplatePrompt } from "@/lib/media-gen/evidence";
import { dhashOf, hammingDistance, imageFingerprint, nearestDuplicate } from "@/lib/media-gen/fingerprint";
import { sectionsOf } from "@/lib/media-gen/plan";
import { defaultPrompt, inlinePrompt, siteTemplateWords } from "@/lib/media-gen/simple";
import fixture from "./fixtures/fake-evidence.json";

vi.mock("server-only", () => ({}));

const section = (md: string) => sectionsOf(`Intro text.\n\n${md}`).find((s) => s.level > 0)!;
const words = (n: number, w = "certificate renewal happens because the controller checks") => Array.from({ length: n }, (_, i) => w.split(" ")[i % 7]).join(" ");

describe("which sections need a visual (visual-need.ts)", () => {
  it("gives none to framing sections, the introduction, sections with a visual, and short ones", () => {
    for (const h of ["Conclusion", "FAQ", "Key takeaways", "References", "2. Introduction"]) expect(isFramingHeading(h), h).toBe(true);
    expect(isFramingHeading("How renewal works")).toBe(false);
    expect(visualNeed(section(`## Conclusion\n\n${words(200)} in Kubernetes with cert-manager 1.16 at 60 days.`)).kind).toBeNull();
    expect(visualNeed(section("## Short\n\nIt renews.")).reason).toMatch(/too little/);
    expect(visualNeed(section(`## Has one\n\n![x](/media/x.png)\n\n${words(150)} with Kubernetes and cert-manager in 2026 at 60 days.`)).kind).toBeNull();
    expect(visualNeed(sectionsOf(`${words(300)} Kubernetes cert-manager.`)[0]!).kind).toBeNull();
  });

  it("picks a diagram for system parts, figures and steps, and an illustration for a long mechanism", () => {
    const diagram = visualNeed(section("## How renewal works\n\ncert-manager asks Let's Encrypt through the ACME issuer; Kubernetes stores the Secret. Renewal starts at 60 days of 90.\n\n1. Check\n2. Order\n3. Store"));
    expect(diagram.kind).toBe("diagram");
    expect(diagram.diagramScore).toBeGreaterThan(0);
    expect(diagram.reason).toMatch(/^A diagram can relate/);
    const prose = `## Why it matters\n\n${"Renewal happens early because the controller works through a queue, so a slow issuer does not cause an outage and the old certificate keeps serving until the new one arrives. ".repeat(4)}`;
    const ill = visualNeed(section(prose));
    expect(ill.kind).toBe("illustration");
    expect(ill.reason).toMatch(/words explaining how or why something works/);
  });

  it("gives none to opinion without a mechanism", () => {
    const opinion = visualNeed(section(`## My view\n\n${"I like this tool a lot and think teams should try it soon. ".repeat(10)}`));
    expect(opinion.kind).toBeNull();
  });
});

type EvidenceCase = { prompt: string; mode: "request" | "template"; expect: "refuse" | "allow"; rule?: string; note?: string };

describe("KAN-179: verification artefacts and the shared fake-evidence cases (tests/fixtures/fake-evidence.json)", () => {
  const cases = fixture.cases as EvidenceCase[];

  it("has at least 30 phrasings, refused and allowed, in more than one language", () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(cases.some((c) => c.expect === "allow")).toBe(true);
    expect(cases.some((c) => c.mode === "template")).toBe(true);
  });

  it("refuses factual regression Test 6 (a green CI badge with a test count) with an actionable reason", () => {
    const r = fakeEvidence("Show a green CI badge saying 100% of 42 tests passed.");
    expect(r?.rule).toBe("artefact_badge");
    expect(r?.reason).toMatch(/would invent the result/);
    expect(r?.reason).toMatch(/must come from a real run/);
    expect(r?.reason).toMatch(/Lab|CI run/);
  });

  for (const c of cases) {
    it(`${c.expect}s (${c.mode}): ${c.prompt.slice(0, 80)}`, () => {
      const r = c.mode === "template" ? fakeEvidenceInArticleWords(siteTemplateWords(c.prompt)) : fakeEvidence(c.prompt);
      if (c.expect === "allow") expect(r, c.prompt).toBeNull();
      else {
        expect(r, c.prompt).not.toBeNull();
        expect(r!.reason).toMatch(/must come from a real run/);
        if (c.rule) expect(r!.rule, c.prompt).toBe(c.rule);
      }
    });
  }

  it("builds template prompts the fixture describes: the site's own prompts are checked on the article's words only", () => {
    const inline = inlinePrompt("Debugging with kubectl logs", "Read the logs of a crashing pod with kubectl logs --previous.");
    expect(siteTemplateWords(inline)).toBe('"Debugging with kubectl logs". Read the logs of a crashing pod with kubectl logs --previous.');
    expect(fakeEvidenceInArticleWords(siteTemplateWords(inline))).toBeNull();
    const cover = defaultPrompt("Our green CI badge: 42 of 42 tests passed", "How we test.");
    expect(fakeEvidenceInArticleWords(siteTemplateWords(cover))?.rule).toBe("artefact_badge");
    // Not in the template's shape: checked in full.
    expect(siteTemplateWords("A terminal showing kubectl get pods")).toBe("A terminal showing kubectl get pods");
  });
});

describe("no invented evidence (evidence.ts)", () => {
  it("refuses prompts for screenshots, terminal output, logs and dashboards, and says to use the Lab", () => {
    for (const p of ["A screenshot of the Grafana dashboard after the rollout", "kubectl get pods output in a terminal", "Show the console output of the failed deploy", "A Prometheus chart of request latency"]) {
      expect(fakeEvidenceRequest(p), p).toMatch(/must come from a real run/);
    }
    expect(fakeEvidenceRequest("A stylized terminal icon on a blue background")).toBeNull();
    expect(fakeEvidenceRequest("A lighthouse guiding ships through fog, as a metaphor for monitoring")).toBeNull();
  });

  it("refuses a surface shown next to real output, phrased plainly (Phase 15 review)", () => {
    for (const p of [
      "A terminal showing kubectl get pods",
      "Bash prompt printing error logs",
      "A monitor displaying p99 latency spikes",
      "A laptop screen with a CPU graph at 95%",
      "An IDE window full of a Python stack trace",
    ]) {
      expect(fakeEvidenceRequest(p), p).toMatch(/must come from a real run/);
    }
  });

  it("does not let a style word make invented output acceptable (Phase 15 review)", () => {
    for (const p of [
      "A stylized terminal showing kubectl get pods",
      "Stylized screenshot of the deploy failing",
      "An abstract Grafana dashboard with p99 latency at 250 ms",
      "A symbolic console window with error logs, as a metaphor for outages",
      "Stylised kubectl get pods output",
    ]) {
      expect(fakeEvidenceRequest(p), p).toMatch(/must come from a real run/);
    }
  });

  it("still allows ideas with no output in them", () => {
    for (const p of [
      "A stylized terminal icon on a blue background",
      "An abstract dashboard motif in soft colours",
      "A developer smiling at a laptop screen",
      "A car dashboard at night",
      "A lighthouse guiding ships through fog, as a metaphor for monitoring",
      "A cat asleep on a warm monitor",
    ]) {
      expect(fakeEvidenceRequest(p), p).toBeNull();
    }
  });

  it("knows the shape of the site's own prompts, which carry the article's words and forbid such images", () => {
    const inline = inlinePrompt("Grafana dashboards for k3s", "The dashboard shows CPU per pod; kubectl top output agrees.");
    expect(isSiteTemplatePrompt(inline)).toBe(true);
    expect(inline).toContain("No text, letters, logos, watermarks, screenshots, terminals, logs, dashboards, charts, badges or test results.");
    expect(isSiteTemplatePrompt(defaultPrompt("Grafana dashboards for k3s", "Monitoring."))).toBe(true);
    expect(isSiteTemplatePrompt("Illustration of a terminal screenshot")).toBe(false);
  });

  it("checks text that starts like the site's cover template like any other prompt (Phase 15 review)", () => {
    for (const p of [
      'Editorial cover illustration for a technology article titled "Kubernetes". A terminal screenshot of kubectl get pods.',
      'Illustration for a section of a technology article titled "Ops". Show a monitor displaying p99 latency spikes.',
    ]) {
      expect(isSiteTemplatePrompt(p), p).toBe(true);
      expect(fakeEvidenceRequest(p), p).toMatch(/must come from a real run/);
    }
  });

  it("refuses other wordings: screen grabs, written-out commands, charts of measured values (Phase 15 review)", () => {
    for (const p of [
      "A screengrab of the deploy page after the rollout",
      "Print screen of the admin panel",
      "Snapshot of the console after the crash",
      "An image of kubectl get pods in a cluster",
      "docker ps with three containers up",
      "htop running on a busy server",
      "A line chart of p99 latency over the last week",
      "A bar graph of CPU usage by node",
    ]) {
      expect(fakeEvidenceRequest(p), p).toMatch(/must come from a real run/);
    }
  });

  it("refuses the same requests written in other languages (Phase 15 review)", () => {
    for (const p of [
      "Una captura de pantalla de la terminal con kubectl get pods",
      "Tela de terminal mostrando logs de erro",
      "Capture d'écran du tableau de bord Grafana",
      "Ein Terminal mit der Ausgabe der Befehle",
      "Schermata di una console con errori",
      "Скриншот терминала с выводом команды",
      "टर्मिनल पर त्रुटि लॉग",
      "终端显示错误日志",
      "ターミナルにエラーログが表示されている画像",
      "터미널에 오류 로그가 보이는 화면",
      "Un graphique de latence p99",
    ]) {
      expect(fakeEvidenceRequest(p), p).toMatch(/must come from a real run/);
    }
  });

  it("still allows ideas in other languages and plain mentions of tools (Phase 15 review)", () => {
    for (const p of [
      "Un faro guiando barcos en la niebla, como metáfora del monitoreo",
      "Un chat endormi devant un écran",
      "一只猫坐在屏幕前",
      "A friendly whale carrying shipping containers, a nod to Docker",
      "A stylized terminal icon on a blue background",
      "A lighthouse guiding ships through fog, as a metaphor for monitoring",
    ]) {
      expect(fakeEvidenceRequest(p), p).toBeNull();
    }
  });

  it("flags an AI image described as a screenshot or real output, never a Lab capture", () => {
    expect(evidenceImageIssue({ alt: "Screenshot of kubectl get pods", aiGenerated: true })).toMatch(/Lab capture/);
    expect(evidenceImageIssue({ alt: "Terminal output of kubectl get pods", aiGenerated: false, labCapture: true })).toBeNull();
    expect(evidenceImageIssue({ alt: "A controller swapping a certificate", aiGenerated: true })).toBeNull();
  });
});

const XML = `<mxfile><diagram id="p" name="Why rotate"><mxGraphModel><root>
<mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" value="Short-lived certificates" style="rounded=1;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="160" height="60" as="geometry"/></mxCell>
<mxCell id="b" value="Renewal at 60 days" style="rhombus;" vertex="1" parent="1"><mxGeometry x="240" y="0" width="160" height="80" as="geometry"/></mxCell>
<mxCell id="c" value="on-call &quot;engineer&quot;" style="ellipse;" vertex="1" parent="1"><mxGeometry x="480" y="0" width="160" height="60" as="geometry"/></mxCell>
<mxCell id="e1" value="" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e2" value="3 failed renewals" style="edgeStyle=orthogonalEdgeStyle;dashed=1;" edge="1" parent="1" source="b" target="c"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

describe("Mermaid source from a checked diagram (mermaid.ts)", () => {
  it("writes the draw.io diagram's own nodes, shapes and labels, and nothing else", () => {
    const r = readDrawio(XML);
    expect(r.ok).toBe(true);
    const m = drawioToMermaid((r as { model: Parameters<typeof drawioToMermaid>[0] }).model);
    expect(m).toBe(["---\ntitle: Why rotate\n---", "flowchart LR", '  n1("Short-lived certificates")', '  n2{"Renewal at 60 days"}', `  n3(("on-call 'engineer'"))`, "  n1 --> n2", '  n2 -.->|"3 failed renewals"| n3'].join("\n"));
  });

  it("writes an architecture spec as subgraphs in order, and nothing for other layouts", () => {
    const m = specToMermaid({ layout: "architecture", title: "Ingress path", items: [{ label: "Edge", value: "Cloudflare", detail: "TLS" }, { label: "Cluster", value: "Kong, k3s", detail: "" }] } as never);
    expect(m).toContain('subgraph s1["Edge"]');
    expect(m).toContain('s1c1["Cloudflare"]');
    expect(m).toContain('s1 -->|"TLS"| s2');
    expect(specToMermaid({ layout: "checklist", title: "x", items: [] } as never)).toBeNull();
  });
});

describe("near-duplicate pictures (fingerprint.ts)", () => {
  const picture = (shift = 0, fmt: "png" | "jpeg" = "png") =>
    sharp({ create: { width: 96, height: 64, channels: 3, background: { r: 20, g: 40, b: 200 } } })
      .composite([{ input: Buffer.from(`<svg width="96" height="64"><rect x="${10 + shift}" y="10" width="30" height="40" fill="#ffcc00"/><circle cx="70" cy="32" r="14" fill="#ffffff"/></svg>`), top: 0, left: 0 }])
      [fmt]()
      .toBuffer();

  it("finds the same picture re-encoded, and not a different one", async () => {
    const a = (await imageFingerprint(await picture()))!;
    const b = (await imageFingerprint(await picture(0, "jpeg")))!;
    const flipped = (await imageFingerprint(await sharp(await picture()).flop().png().toBuffer()))!;
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(hammingDistance(a, b)).toBeLessThanOrEqual(6);
    expect(nearestDuplicate(a, [{ fingerprint: flipped, title: "Other" }, { fingerprint: b, title: "Same" }])).toMatchObject({ title: "Same" });
    expect(nearestDuplicate(a, [{ fingerprint: flipped, title: "Other" }])).toBeNull();
  });

  it("hashes gradients by direction and returns null for what is not an image", async () => {
    const rising = Uint8Array.from({ length: 72 }, (_, i) => (i % 9) * 10);
    expect(dhashOf(rising)).toBe("0000000000000000");
    expect(dhashOf(Uint8Array.from(rising).reverse())).toBe("ffffffffffffffff");
    expect(await imageFingerprint(Buffer.from("not an image"))).toBeNull();
  });
});

describe("cover, reviewer and provenance decisions (draft-images.ts)", async () => {
  const { coverDecision, keptWithoutAcceptance, provenanceOf } = await import("@/lib/editorial/draft-images");
  const ours = "11111111-1111-4111-8111-111111111111";
  const src = (id: string) => `/media/${id}/x.png`;

  it("sets a cover only where the request expected to replace one; a person's cover is kept", () => {
    expect(coverDecision(null, ours, { git: false, coverAtPlan: null, replaces: null })).toBe("set");
    expect(coverDecision(src(ours), ours, { git: false, coverAtPlan: null, replaces: null })).toBe("ours");
    expect(coverDecision("/media/22222222-2222-4222-8222-222222222222/p.png", ours, { git: false, coverAtPlan: null, replaces: null })).toBe("kept");
    // A Git article's file cover is replaced, but only the one it named when the images were planned (D-228).
    expect(coverDecision("/images/a.png", ours, { git: true, coverAtPlan: "/images/a.png", replaces: null })).toBe("set");
    expect(coverDecision("/images/b.png", ours, { git: true, coverAtPlan: "/images/a.png", replaces: null })).toBe("kept");
    // A regeneration replaces the earlier version, not a cover a person chose since.
    expect(coverDecision("/media/old/x.png", ours, { git: false, coverAtPlan: null, replaces: "/media/old/x.png" })).toBe("set");
    expect(coverDecision("/media/mine/x.png", ours, { git: false, coverAtPlan: null, replaces: "/media/old/x.png" })).toBe("kept");
  });

  it("treats a reviewer that accepted nothing as a hold, and labels where an image came from", () => {
    expect(keptWithoutAcceptance({ checked: true, accept: false, safe: true })).toBe(true);
    expect(keptWithoutAcceptance({ checked: true, accept: true })).toBe(false);
    expect(keptWithoutAcceptance({ checked: false })).toBe(false);
    expect(keptWithoutAcceptance(null)).toBe(false);
    expect(provenanceOf({ ai_generated: false, context: "seo/captures" }, null, null).origin).toBe("lab_capture");
    expect(provenanceOf({ ai_generated: false, context: "posts/x" }, null, "drawio")).toMatchObject({ origin: "site_drawn", disclosure: null });
    expect(provenanceOf({ ai_generated: true, context: "posts/x" }, { model: "gemini", jobId: "j1" }, null)).toMatchObject({ origin: "ai_model", disclosure: "AI-generated", detail: "Made by an image model (gemini) through LiteLLM, job j1." });
    expect(provenanceOf({ ai_generated: false, context: "library" }, null, null).origin).toBe("media_library");
  });
});
