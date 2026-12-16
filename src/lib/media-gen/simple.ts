import type { MediaCapabilities } from "./capabilities";
import { nearestSize } from "./catalog";
import { NO_FAKE_EVIDENCE } from "./evidence";

/**
 * The simple image generation (owner 2026-12-04: "not satisfied", "10 days back images were good", "I don't want a
 * bunch of options"). The covers of 2026-11 came from the same model (Gemini 3.1 Flash Image at 1K) with one plain
 * prompt at 16:9, before D-112. Since 2026-12-01 the prompt also carried the article's section headings and a look
 * with labels, and the model drew posters of headings with misspelled words, at 3:2. Pure and client-safe: the editor's
 * one-click featured image and article image (D-147) and the automatic cover of a handed-off draft
 * (lib/seo-intel/handoff.ts) all use it.
 */

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * A cover's prompt: the one the editor used before D-112 (the title, the summary and a plain style line), with the
 * article's topics (category and up to three tags) as one short line when known, so the subject is the article's.
 */
const COVER_LEAD = "Editorial cover illustration for a technology article titled";
const COVER_STYLE = "Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks.";
const INLINE_LEAD = "Illustration for a section of a technology article titled";
const INLINE_ABOUT = "The section is about:";
const INLINE_ASK = "Show this one idea as a single clear visual.";
const INLINE_STYLE = `Clean, modern, professional explanatory style that makes the idea easy to grasp. No text, letters, logos, watermarks, ${NO_FAKE_EVIDENCE}.`;

/**
 * The article's own words in a prompt built by `defaultPrompt` or `inlinePrompt` (its title, summary, topics or section
 * text), without the template's fixed sentences, for the fake-evidence check of site prompts (KAN-179, jobs.ts
 * `sitePrompt`). Text that is not in the template's shape comes back whole, so it is checked in full.
 */
export function siteTemplateWords(prompt: string): string {
  let p = clean(prompt);
  for (const fixed of [COVER_STYLE, INLINE_STYLE, INLINE_ASK]) p = p.split(fixed).join(" ");
  for (const lead of [COVER_LEAD, INLINE_LEAD]) if (p.startsWith(lead)) p = p.slice(lead.length);
  return clean(p.split(INLINE_ABOUT).join(" "));
}

/** KAN-174 (D-390): the site's visual style (Editorial Settings → Images), one line before the template's own style. */
const styleLine = (style: string | null | undefined) => {
  const s = clean(style ?? "").slice(0, 300).replace(/[.\s]+$/, "");
  return s ? `Site visual style: ${s}.` : "";
};

export function defaultPrompt(title: string, summary: string, topics: readonly string[] = [], style: string | null = null): string {
  const seen = new Set<string>();
  const topic = topics
    .map((t) => clean(t).slice(0, 40))
    .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
    .slice(0, 4);
  return [
    `${COVER_LEAD} "${clean(title) || "Untitled"}".`,
    clean(summary),
    topic.length ? `Topic: ${topic.join(", ")}.` : "",
    styleLine(style),
    COVER_STYLE,
  ]
    .filter(Boolean)
    .join(" ");
}

/** How much of the selected text or section an article image's prompt carries: the gist, not the whole section (455 since KAN-179, so the longer
 * leave-out clause keeps the prompt within its old length). */
export const HINT_MAX = 455;

/**
 * An article image's prompt: the selected text or the section at the cursor (its heading and paragraph), with the
 * article's title for context, so the image explains that one idea rather than the whole article (or the cover).
 */
export function inlinePrompt(title: string, hint: string, style: string | null = null): string {
  const h = clean(hint);
  const gist = h.length > HINT_MAX ? `${h.slice(0, HINT_MAX - 1).replace(/\s+\S*$/, "")}…` : h;
  return [
    `${INLINE_LEAD} "${clean(title) || "Untitled"}".`,
    gist ? `${INLINE_ABOUT} ${gist}` : "",
    INLINE_ASK,
    styleLine(style),
    INLINE_STYLE,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Featured images: 16:9, the frame of the site's cards. Article images: 3:2, the shape of a figure in the text. */
export const FEATURED_ASPECT = 16 / 9;
export const ARTICLE_ASPECT = 3 / 2;
/** Kept for callers of D-146. */
export const SIMPLE_ASPECT = FEATURED_ASPECT;

/**
 * The job request: the prompt as written, one image (16:9 for a cover, 3:2 in the text), no style preset, no prompt
 * rewriting and no review. It still runs as a job of the Image generation flow through LiteLLM, which writes the alt
 * text from the finished image. Without the model's sizes (`caps` null) the server picks the size nearest the purpose's
 * shape (featured 16:9, illustration 3:2). Every option stays in Media → Generate.
 */
export function simpleRequest(prompt: string, caps: Pick<MediaCapabilities, "image"> | null, extra: { purpose: string; postId?: string | null; pageSlug?: string | null; context?: string }) {
  const sizes = caps?.image.controls?.sizes ?? [];
  return {
    kind: "image" as const,
    purpose: extra.purpose,
    prompt: prompt.trim(),
    source: "prompt" as const,
    ...(sizes.length ? { size: nearestSize(sizes, extra.purpose === "featured" ? FEATURED_ASPECT : ARTICLE_ASPECT) } : {}),
    count: 1,
    mode: "crew" as const,
    enhance: false,
    review: false,
    postId: extra.postId || undefined,
    pageSlug: extra.postId ? undefined : extra.pageSlug || undefined,
    context: extra.context,
  };
}
