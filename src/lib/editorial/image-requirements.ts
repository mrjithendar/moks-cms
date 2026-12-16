import type { Section, SectionTarget } from "../media-gen/plan";

/**
 * The writer's image requirements (D-346, KAN-174 / D-390): what draft_topic_flow's writer said the article needs, in
 * the draft's document as `image_requirements` (seo-agent/app/agents/schemas.py ImageRequirement, kept only under the
 * article's own H2s by draft_topic.py). Before KAN-174 the image planner (draft-images.ts planImages) never read them;
 * now each one becomes a plan entry, or a plan entry that is not made with the reason why. Pure and deterministic: no
 * model decides anything here.
 */

export const REQUIREMENT_PURPOSES = ["cover", "diagram", "screenshot", "illustration"] as const;
export type RequirementPurpose = (typeof REQUIREMENT_PURPOSES)[number];

/** The writer keeps at most 12 (catalogue.py); more in a document is not trusted. */
export const MAX_REQUIREMENTS = 12;

export type ImageRequirement = {
  /** Its place in the writer's list (0-based), so every outcome can be traced back to it. */
  index: number;
  purpose: RequirementPurpose;
  /** The H2 the image belongs under; empty for the cover. */
  section: string;
  description: string;
  altText: string;
};

const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** A heading as the writer and the body may spell it differently (case, spaces, a trailing colon or full stop). */
export const headingKey = (h: string) => h.toLowerCase().replace(/[`*_]/g, "").replace(/[:.\s]+$/g, "").replace(/\s+/g, " ").trim();

/**
 * The requirements in a draft's document (pure): `image_requirements` as the agent writes it (snake_case), tolerant of
 * a missing or malformed list. A requirement with neither a description nor alt text says nothing and is dropped, as the
 * writer's own check does.
 */
export function requirementsOf(doc: Record<string, unknown> | null | undefined): ImageRequirement[] {
  const raw = doc?.image_requirements;
  if (!Array.isArray(raw)) return [];
  const out: ImageRequirement[] = [];
  raw.slice(0, MAX_REQUIREMENTS).forEach((r, index) => {
    if (!r || typeof r !== "object") return;
    const o = r as Record<string, unknown>;
    const purpose = (REQUIREMENT_PURPOSES as readonly string[]).includes(String(o.purpose)) ? (o.purpose as RequirementPurpose) : "illustration";
    const description = line(o.description, 500);
    const altText = line(o.alt_text ?? o.altText, 300);
    if (!description && !altText) return;
    out.push({ index, purpose, section: purpose === "cover" ? "" : line(o.section, 200), description, altText });
  });
  return out;
}

/** What the plan keeps of a requirement on its row (generation.plan.requirement), for the review page and retries. */
export type RequirementRecord = { index: number; purpose: RequirementPurpose; section: string; description: string };
export const recordOf = (r: ImageRequirement): RequirementRecord => ({ index: r.index, purpose: r.purpose, section: r.section, description: r.description });

export type RequirementKind = "featured_image" | "technical_diagram" | "supporting_illustration" | "inline_image";

/** One requirement's outcome (pure result of mapRequirements). */
export type RequirementMatch =
  | { requirement: ImageRequirement; outcome: "cover" }
  | { requirement: ImageRequirement; outcome: "existing"; section: SectionTarget }
  | { requirement: ImageRequirement; outcome: "new"; assetType: "technical_diagram" | "supporting_illustration"; section: SectionTarget }
  | { requirement: ImageRequirement; outcome: "unmet"; assetType: RequirementKind; section: SectionTarget | null; reason: string };

const targetOf = (s: Section): SectionTarget => ({ heading: s.heading, level: s.level, ordinal: s.ordinal, index: s.index });

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Map the writer's requirements onto the article (pure), before the planner fills any gaps from the headings:
 * - the cover requirement describes the cover (only the first; an article has one cover);
 * - a section that already has a media library image (a Lab capture, a person's upload) keeps it: the requirement is met
 *   by it; one with another visual (a figure, a video, an embed) gets nothing new;
 * - a diagram or an illustration goes to its section, within the owner's numbers (Editorial Settings → Images), which
 *   stay a maximum: requirements use them first, headings get what is left;
 * - a screenshot is never drawn by a model (D-348, KAN-179): it is met only by an image already in the section;
 * - a section the article no longer has, a second image for one section, or a number used up: not made, with why.
 * `budget` is the owner's numbers; the result says what is left of them for the headings.
 */
export function mapRequirements(
  sections: readonly Section[],
  sectionsWithImages: ReadonlySet<number>,
  requirements: readonly ImageRequirement[],
  budget: { infographics: number; articleImages: number },
  opts: { ownImagesOnly?: boolean } = {},
): { matches: RequirementMatch[]; left: { infographics: number; articleImages: number }; taken: Set<number> } {
  const headed = sections.filter((s) => s.level > 0);
  const byKey = new Map<string, Section>();
  for (const s of headed) if (!byKey.has(headingKey(s.heading))) byKey.set(headingKey(s.heading), s);
  const left = { ...budget };
  const taken = new Set<number>();
  let cover = false;
  const matches: RequirementMatch[] = [];
  for (const r of requirements) {
    if (r.purpose === "cover" || !r.section) {
      if (r.purpose !== "cover" && r.purpose !== "illustration") {
        matches.push({ requirement: r, outcome: "unmet", assetType: kindOf(r.purpose), section: null, reason: `The writer asked for a ${r.purpose} without naming its section.` });
        continue;
      }
      if (cover) {
        matches.push({ requirement: r, outcome: "unmet", assetType: "featured_image", section: null, reason: "An article has one cover; an earlier requirement describes it." });
        continue;
      }
      cover = true;
      matches.push({ requirement: r, outcome: "cover" });
      continue;
    }
    const s = byKey.get(headingKey(r.section));
    if (!s) {
      matches.push({ requirement: r, outcome: "unmet", assetType: kindOf(r.purpose), section: null, reason: `Its section "${r.section.slice(0, 120)}" is no longer in the article.` });
      continue;
    }
    const target = targetOf(s);
    if (sectionsWithImages.has(s.index) && !taken.has(s.index)) {
      taken.add(s.index);
      matches.push({ requirement: r, outcome: "existing", section: target });
      continue;
    }
    if (taken.has(s.index)) {
      matches.push({ requirement: r, outcome: "unmet", assetType: kindOf(r.purpose), section: target, reason: "One image per section: an earlier requirement already gives this section its image." });
      continue;
    }
    if (s.visuals > 0) {
      matches.push({ requirement: r, outcome: "unmet", assetType: kindOf(r.purpose), section: target, reason: "The section already has a figure, video or embed, and a section gets one visual." });
      continue;
    }
    if (r.purpose === "screenshot") {
      matches.push({ requirement: r, outcome: "unmet", assetType: "inline_image", section: target, reason: "A screenshot must come from a real run (a Lab capture or a person's upload), never an image model: add one in the editor." });
      continue;
    }
    if (opts.ownImagesOnly) {
      matches.push({ requirement: r, outcome: "unmet", assetType: kindOf(r.purpose), section: target, reason: "The article brings its own images, so no new ones are made for it." });
      continue;
    }
    const field = r.purpose === "diagram" ? "infographics" : "articleImages";
    if (left[field] <= 0) {
      const allowed = budget[field];
      const what = r.purpose === "diagram" ? "diagram" : "article image";
      matches.push({
        requirement: r,
        outcome: "unmet",
        assetType: kindOf(r.purpose),
        section: target,
        reason: allowed > 0 ? `Editorial Settings → Images allows ${plural(allowed, what)} per draft, and earlier requirements used ${allowed === 1 ? "it" : "them"}.` : `Editorial Settings → Images allows no ${what}s in drafts.`,
      });
      continue;
    }
    left[field] -= 1;
    taken.add(s.index);
    matches.push({ requirement: r, outcome: "new", assetType: r.purpose === "diagram" ? "technical_diagram" : "supporting_illustration", section: target });
  }
  return { matches, left, taken };
}

function kindOf(purpose: RequirementPurpose): RequirementKind {
  return purpose === "cover" ? "featured_image" : purpose === "diagram" ? "technical_diagram" : purpose === "screenshot" ? "inline_image" : "supporting_illustration";
}

/** The reason recorded on a row planned from a requirement (generation.plan.reason). */
export function requirementReason(r: ImageRequirement, outcome: "cover" | "existing" | "new"): string {
  const asked = `The writer asked for ${r.purpose === "illustration" ? "an illustration" : `a ${r.purpose}`}${r.description ? `: ${r.description.slice(0, 200)}` : ""}`;
  return outcome === "existing" ? `${asked}. The section already has this image, so it is kept.` : `${asked}.`;
}
