/**
 * "Improve my prompt with AI" in the image dialogs (owner request 2026-12-01: the crew's rewrites made "comedy" images,
 * so the person decides each time). On: the Visual crew plans the picture from the article and writes the model's prompt.
 * Off (`enhance: false`): the same CrewAI flow runs, but the model gets the prompt box as written, so the box must then
 * hold everything: for an article, its title and summary, which the person can edit. Pure, so it is tested without a DOM.
 */
import type { FormValues } from "./GenerationForm";

export type ArticleRef = { title: string; summary?: string | null };

/** The words an article starts from when the prompt is used as written. */
export function articleWords(article: ArticleRef): string {
  return [`An image for the article “${article.title.trim() || "Untitled"}”.`, (article.summary ?? "").trim()].filter(Boolean).join(" ");
}

/**
 * Switch prompt enhancement. Off with an article: the article's words go into the prompt box (with anything the person
 * had added after them), and the box becomes the whole prompt. On again: if the box still starts with those words, they
 * come out and the article is the starting point again, with whatever was added kept as the addition.
 */
export function withEnhancement(v: FormValues, on: boolean, article?: ArticleRef | null): FormValues {
  if (on) {
    if (!article || v.enhance) return { ...v, enhance: true };
    const words = articleWords(article);
    if (!v.prompt.startsWith(words)) return { ...v, enhance: true };
    return { ...v, enhance: true, source: "summary", prompt: v.prompt.slice(words.length).trim() };
  }
  if (!article || v.source === "prompt") return { ...v, enhance: false };
  return { ...v, enhance: false, source: "prompt", prompt: [articleWords(article), v.prompt.trim()].filter(Boolean).join(" ") };
}

/** The person's last choice, in this browser only (a convenience: anything unreadable means "on", the default). */
const KEY = "moks-cms:media-gen:enhance-prompt";

export function rememberedEnhancement(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function rememberEnhancement(on: boolean): void {
  try {
    window.localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // private window, blocked storage: the choice simply is not remembered
  }
}
