import type { MediaCapabilities } from "./capabilities";
import { nearestSize } from "./catalog";

/**
 * The simple image generation (owner 2026-12-04: "not satisfied", "10 days back images were good", "I don't want a
 * bunch of options"). The covers of 2026-11 came from the same model (Gemini 3.1 Flash Image at 1K) with one plain
 * prompt at 16:9, before D-112. Since 2026-12-01 the prompt also carried the article's section headings and a look
 * with labels, and the model drew posters of headings with misspelled words, at 3:2. Pure and client-safe: the editor's
 * dialog and the automatic cover of a handed-off draft (lib/seo-intel/handoff.ts) both use it.
 */

/** A cover's prompt: the one the editor used before D-112. The title, the summary and a plain style line. */
export function defaultPrompt(title: string, summary: string): string {
  return [`Editorial cover illustration for a technology article titled "${title.trim() || "Untitled"}".`, summary.trim(), "Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks."].filter(Boolean).join(" ");
}

/** Prompt for an image inside the article: about the text being illustrated, not the whole post (as before D-112). */
export function inlinePrompt(title: string, hint: string): string {
  return [
    `Illustration for a section of a technology article titled "${title.trim() || "Untitled"}".`,
    hint.trim() ? `The section is about: ${hint.trim()}` : "",
    "Clean, modern, professional explanatory style that makes the idea easy to grasp. No text, letters, logos or watermarks.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The shape of every simple image: 16:9, the frame of the site's cards (the closest size the model offers). */
export const SIMPLE_ASPECT = 16 / 9;

/**
 * The job request: the prompt as written, one 16:9 image, no style preset, no prompt rewriting and no review. It still
 * runs as a job of the Image generation flow through LiteLLM, which writes the alt text from the finished image. Every
 * option stays in Media → Generate.
 */
export function simpleRequest(prompt: string, caps: Pick<MediaCapabilities, "image"> | null, extra: { purpose: string; postId?: string | null; pageSlug?: string | null; context?: string }) {
  const sizes = caps?.image.controls?.sizes ?? [];
  return {
    kind: "image" as const,
    purpose: extra.purpose,
    prompt: prompt.trim(),
    source: "prompt" as const,
    ...(sizes.length ? { size: nearestSize(sizes, SIMPLE_ASPECT) } : {}),
    count: 1,
    mode: "crew" as const,
    enhance: false,
    review: false,
    postId: extra.postId || undefined,
    pageSlug: extra.postId ? undefined : extra.pageSlug || undefined,
    context: extra.context,
  };
}
