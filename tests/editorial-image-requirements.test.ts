/**
 * KAN-174 (D-390): the image planner reads the writer's image requirements first, fills what the owner's numbers leave
 * from the headings, records every requirement it cannot make with the reason, and adds the site's visual style to the
 * image prompts. Pure: no database (the planner's database side is in tests/editorial-research-drafting.test.ts).
 *
 * Mocked vs live: nothing is mocked; these are pure functions (planImages, mapRequirements, requirementsOf, the prompt
 * builders and the settings schema).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const draftImages = await import("@/lib/editorial/draft-images");
const req = await import("@/lib/editorial/image-requirements");
const { imagesSettingsSchema } = await import("@/lib/editorial/images");
const { defaultPrompt, inlinePrompt } = await import("@/lib/media-gen/simple");

const BODY = [
  "cert-manager renews a certificate before it expires, and the moment is decided by the Certificate resource.",
  "",
  "## Why rotate",
  "",
  "Short-lived certificates limit the damage of a leaked key. Rotating every 90 days, with renewal at 60 days, leaves 30 days to notice a failure; 3 failed renewals in a row page the on-call engineer.",
  "",
  "## How cert-manager renews",
  "",
  ...Array(5).fill("The controller compares the certificate's notAfter with renewBefore and issues a new CertificateRequest through the same issuer, so the Secret is replaced in place and pods that watch it reload the key."),
  "",
  "## Verify",
  "",
  "Check the Certificate's Ready condition and the Secret's new notAfter date.",
].join("\n");

const doc = (reqs: Record<string, unknown>[]) => ({ image_requirements: reqs });
const reqsOf = (reqs: Record<string, unknown>[]) => req.requirementsOf(doc(reqs));
const row = (p: { position: number; assetType: string; section: { heading: string } | null; source?: string; unmet?: string; requirement?: { index: number } }) => [p.position, p.assetType, p.section?.heading ?? null, p.source ?? null, p.requirement?.index ?? null, p.unmet ?? null];

describe("the writer's image requirements come first (KAN-174)", () => {
  it("puts the writer's diagram in its own section, and only then fills the numbers left from the headings", () => {
    // Before KAN-174 the diagram went to the data-richest section ("Why rotate") whatever the writer asked.
    const reqs = reqsOf([{ purpose: "diagram", section: "Verify", description: "The Ready condition and notAfter, before and after renewal", alt_text: "Certificate status before and after renewal" }]);
    const plan = draftImages.planImages(BODY, { articleImages: 1, infographics: 1 }, null, reqs);
    expect(plan.map(row)).toEqual([
      [0, "featured_image", null, null, null, null],
      [1, "supporting_illustration", "How cert-manager renews", "heading", null, null],
      [2, "technical_diagram", "Verify", "requirement", 0, null],
    ]);
    expect(plan[2]!.reason).toBe("The writer asked for a diagram: The Ready condition and notAfter, before and after renewal.");
    expect(plan[2]!.requirement).toEqual({ index: 0, purpose: "diagram", section: "Verify", description: "The Ready condition and notAfter, before and after renewal" });
  });

  it("maps every requirement to an entry: the ones it cannot make are recorded last with the reason, and start nothing", () => {
    const reqs = reqsOf([
      { purpose: "cover", description: "A renewal timeline", alt_text: "A certificate timeline" },
      { purpose: "diagram", section: "Rollback", description: "How to roll back a renewal" }, // a section the edit removed
      { purpose: "screenshot", section: "Verify", description: "kubectl describe certificate output" },
      { purpose: "diagram", section: "why rotate:", description: "Renewal at 60 of 90 days" }, // spelled differently
      { purpose: "illustration", section: "Why rotate", description: "A second image for the same section" },
      { purpose: "diagram", section: "How cert-manager renews", description: "The controller loop" }, // one diagram allowed
      { purpose: "cover", description: "Another cover" },
    ]);
    const plan = draftImages.planImages(BODY, { articleImages: null, infographics: 1 }, null, reqs);
    expect(plan.map(row)).toEqual([
      [0, "featured_image", null, "requirement", 0, null],
      [1, "technical_diagram", "Why rotate", "requirement", 3, null],
      [2, "technical_diagram", null, "requirement", 1, 'Its section "Rollback" is no longer in the article.'],
      [3, "inline_image", "Verify", "requirement", 2, expect.stringMatching(/^A screenshot must come from a real run/)],
      [4, "supporting_illustration", "Why rotate", "requirement", 4, expect.stringMatching(/^One image per section/)],
      [5, "technical_diagram", "How cert-manager renews", "requirement", 5, "Editorial Settings → Images allows 1 diagram per draft, and earlier requirements used it."],
      [6, "featured_image", null, "requirement", 6, "An article has one cover; an earlier requirement describes it."],
    ]);
    // Every requirement is accounted for, each once.
    expect(plan.flatMap((p) => (p.requirement ? [p.requirement.index] : [])).sort()).toEqual(reqs.map((r) => r.index).sort());
    expect(plan[0]!.reason).toBe("The writer asked for a cover: A renewal timeline.");
  });

  it("keeps the owner's numbers a maximum: requirements use them first and headings get none left", () => {
    const reqs = reqsOf([
      { purpose: "illustration", section: "Verify", description: "A cluster with a renewed Secret" },
      { purpose: "illustration", section: "Why rotate", description: "A leaked key's blast radius" },
    ]);
    const plan = draftImages.planImages(BODY, { articleImages: 1, infographics: null }, null, reqs);
    expect(plan.map(row)).toEqual([
      [0, "featured_image", null, null, null, null],
      [1, "supporting_illustration", "Verify", "requirement", 0, null],
      [2, "supporting_illustration", "Why rotate", "requirement", 1, "Editorial Settings → Images allows 1 article image per draft, and earlier requirements used it."],
    ]);
    expect(draftImages.planImages(BODY, { articleImages: null, infographics: null }, null, reqs).at(-1)!.unmet).toBe("Editorial Settings → Images allows no article images in drafts.");
  });

  it("a section that already has its image keeps it: the requirement is met by it and no new image is made there", () => {
    const body = BODY.replace("## Verify\n", "## Verify\n\n![Ready condition](/media/00000000-0000-4000-8000-000000000001/capture.png)\n");
    const reqs = reqsOf([{ purpose: "screenshot", section: "Verify", description: "The Ready condition" }]);
    const plan = draftImages.planImages(body, { articleImages: 3, infographics: null }, null, reqs);
    const verify = plan.filter((p) => p.section?.heading === "Verify");
    expect(verify.map(row)).toEqual([[verify[0]!.position, "inline_image", "Verify", "requirement", 0, null]]);
    expect(verify[0]!.src).toBe("/media/00000000-0000-4000-8000-000000000001/capture.png");
    expect(verify[0]!.reason).toMatch(/already has this image, so it is kept\.$/);
  });

  it("an article that brings its own images (pushed from Git) gets no new ones, and says so for each requirement", () => {
    const body = `${BODY}\n\n![Own](/media/00000000-0000-4000-8000-000000000002/own.png)`;
    const reqs = reqsOf([{ purpose: "diagram", section: "Why rotate", description: "Renewal timeline" }]);
    const plan = draftImages.planImages(body, { articleImages: 1, infographics: 1 }, null, reqs, { onlyWhenNone: true, newCover: true });
    expect(plan.filter((p) => !p.src && p.assetType !== "featured_image").map(row)).toEqual([[2, "technical_diagram", "Why rotate", "requirement", 0, "The article brings its own images, so no new ones are made for it."]]);
  });

  it("without requirements the plan is what it was (headings only)", () => {
    const plan = draftImages.planImages(BODY, { articleImages: 1, infographics: 1 }, null);
    expect(plan.map((p) => [p.assetType, p.section?.heading ?? null, p.source ?? null])).toEqual([
      ["featured_image", null, null],
      ["technical_diagram", "Why rotate", "heading"],
      ["supporting_illustration", "How cert-manager renews", "heading"],
    ]);
  });
});

describe("reading the requirements from a draft's document (pure)", () => {
  it("is tolerant of a missing or malformed list, keeps at most 12 and drops ones that say nothing", () => {
    expect(req.requirementsOf(null)).toEqual([]);
    expect(req.requirementsOf({ image_requirements: "a diagram" })).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => ({ purpose: "diagram", section: `S${i}`, description: `d${i}` }));
    expect(req.requirementsOf(doc(many))).toHaveLength(req.MAX_REQUIREMENTS);
    expect(reqsOf([null, 7, { purpose: "diagram", section: "Verify" }, { purpose: "video", section: "  Verify ", description: "  a   picture " }])).toEqual([
      { index: 3, purpose: "illustration", section: "Verify", description: "a picture", altText: "" },
    ]);
    expect(reqsOf([{ purpose: "cover", section: "Verify", alt_text: "A timeline" }])[0]).toMatchObject({ purpose: "cover", section: "" });
  });

  it("matches headings spelled differently (case, spaces, a trailing colon, inline code marks)", () => {
    expect(req.headingKey("  How `cert-manager`  Renews: ")).toBe(req.headingKey("how cert-manager renews"));
  });
});

describe("the site visual style (Editorial Settings → Images)", () => {
  it("goes into the cover and article image prompts, before the template's own style", () => {
    const cover = defaultPrompt("Rotating certificates", "When renewal happens.", ["kubernetes"], "Flat line art, muted blues and greys.");
    expect(cover).toContain("Site visual style: Flat line art, muted blues and greys.");
    expect(cover).not.toContain("greys..");
    const inline = inlinePrompt("Rotating certificates", "How cert-manager renews", "  Flat   line art ");
    expect(inline).toContain("Site visual style: Flat line art.");
    expect(defaultPrompt("Rotating certificates", "When renewal happens.")).not.toContain("Site visual style");
    expect(inlinePrompt("Rotating certificates", "x", null)).not.toContain("Site visual style");
  });

  it("is optional, empty means none, and it is at most 300 characters", () => {
    expect(imagesSettingsSchema.parse({ articleImages: null, infographics: null })).toEqual({ articleImages: null, infographics: null, styleProfile: null });
    expect(imagesSettingsSchema.parse({ articleImages: null, infographics: null, styleProfile: "   " }).styleProfile).toBeNull();
    expect(imagesSettingsSchema.parse({ articleImages: 1, infographics: null, styleProfile: " Flat line art " }).styleProfile).toBe("Flat line art");
    expect(imagesSettingsSchema.safeParse({ articleImages: null, infographics: null, styleProfile: "x".repeat(301) }).success).toBe(false);
  });
});
