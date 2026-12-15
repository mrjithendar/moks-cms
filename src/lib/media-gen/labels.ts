/**
 * "AI-generated" labels for readers (D-143). An image an image or video model made (media.ai_generated: a kept
 * generation, a news desk AI cover) carries a small label where readers see it: inline in articles and pages
 * (components/ContentImage.tsx) and on listing cards' covers (components/CoverImage.tsx, via Article.coverAiLabel).
 * Drawn infographics and diagrams are the site's own drawing of the author's words, so they are never labelled; nor
 * are uploads. Admins can switch the label off (Editorial → Editorial Settings → Writing → Images → AI image labels, MEDIA_AI_LABEL_OFF).
 */

type Env = Record<string, string | undefined>;

export const AI_LABEL = "AI-generated";

/** On unless MEDIA_AI_LABEL_OFF is "true" (the runtime settings' boolean). */
export function aiLabelsOn(env: Env): boolean {
  return (env.MEDIA_AI_LABEL_OFF ?? "").trim().toLowerCase() !== "true";
}

/** The current choice; labels stay on when the settings cannot be read (the honest default). */
export async function aiLabels(): Promise<boolean> {
  try {
    return aiLabelsOn(await (await import("../runtime-settings")).effectiveEnv());
  } catch {
    return true;
  }
}

/** The media id in a /media/<id>/<file> address, or null for site images and anything else. */
export function mediaIdOf(src: string | null | undefined): string | null {
  return /^\/media\/([0-9a-f-]{36})\/[^/?#]+$/.exec(src ?? "")?.[1] ?? null;
}
