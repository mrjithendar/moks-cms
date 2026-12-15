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
export function defaultPrompt(title: string, summary: string, topics: readonly string[] = []): string {
  const seen = new Set<string>();
  const topic = topics
    .map((t) => clean(t).slice(0, 40))
    .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
    .slice(0, 4);
  return [
    `Editorial cover illustration for a technology article titled "${clean(title) || "Untitled"}".`,
    clean(summary),
    topic.length ? `Topic: ${topic.join(", ")}.` : "",
    "Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** How much of the selected text or section an article image's prompt carries: the gist, not the whole section. */
export const HINT_MAX = 470;

/**
 * An article image's prompt: the selected text or the section at the cursor (its heading and paragraph), with the
 * article's title for context, so the image explains that one idea rather than the whole article (or the cover).
 */
export function inlinePrompt(title: string, hint: string): string {
  const h = clean(hint);
  const gist = h.length > HINT_MAX ? `${h.slice(0, HINT_MAX - 1).replace(/\s+\S*$/, "")}…` : h;
  return [
    `Illustration for a section of a technology article titled "${clean(title) || "Untitled"}".`,
    gist ? `The section is about: ${gist}` : "",
    "Show this one idea as a single clear visual.",
    `Clean, modern, professional explanatory style that makes the idea easy to grasp. No text, letters, logos, watermarks, ${NO_FAKE_EVIDENCE}.`,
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
