"use server";

import { editorActor } from "@/lib/admin";
import { PostError } from "@/lib/posts";
import { metaSuggestAvailability, suggestMeta, SuggestionsOff, type MetaAvailability, type MetaSuggestInput, type MetaSuggestions } from "@/lib/seo/meta-suggest";

/**
 * The post and page editors' Suggest buttons for the SEO title and meta description (D-131). The signed-in editor is
 * checked here and the service checks they may edit that post or page. Nothing is saved: the options go back to the
 * editor, which only fills the field the author picks.
 */

export type MetaSuggestResult = { ok: true; value: MetaSuggestions } | { ok: false; error: string; off?: boolean };

/** Whether the Suggest buttons are on (a model is configured, the LiteLLM budget has room), and why not. */
export async function seoSuggestStatusAction(): Promise<MetaAvailability> {
  try {
    await editorActor();
  } catch (e) {
    if (e instanceof PostError) return { ok: false, code: "not_allowed", reason: e.message };
    throw e;
  }
  return metaSuggestAvailability();
}

export async function suggestSeoMetaAction(input: MetaSuggestInput): Promise<MetaSuggestResult> {
  try {
    const actor = await editorActor();
    return { ok: true, value: await suggestMeta(actor, input) };
  } catch (e) {
    if (e instanceof SuggestionsOff) return { ok: false, error: e.message, off: true };
    if (e instanceof PostError) return { ok: false, error: e.message };
    throw e;
  }
}
