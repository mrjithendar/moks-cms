"use server";

import { revalidatePath } from "next/cache";
import { adminActor } from "@/lib/admin";
import { PostError } from "@/lib/posts";
import { saveAgentContentSettings } from "@/lib/seo/agent-settings";
import { settingsCategoryHref } from "@/lib/settings-areas";

export type AiContentFormState = { ok?: string; error?: string; issues?: string[] };

/** Settings → Search & SEO → Content for AI agents (AiContentSettings.tsx). Admins only; the checks are saveAgentContentSettings's. */
export async function saveAiContentAction(_prev: AiContentFormState, form: FormData): Promise<AiContentFormState> {
  const actor = await adminActor();
  const on = (k: string) => form.get(k) === "true";
  try {
    await saveAgentContentSettings(actor, {
      markdown: on("markdown"),
      llmsFull: on("llmsFull"),
      llmsFullMaxBytes: String(form.get("llmsFullMaxBytes") ?? ""),
      contentSignals: on("contentSignals"),
    });
    revalidatePath(settingsCategoryHref("seo"));
    return { ok: "Saved. It applies at once on every server; Cloudflare's copies are purged when purging is on (Settings → System → Cloudflare cache)." };
  } catch (error) {
    if (error instanceof PostError) return { error: error.message, issues: error.issues };
    if ((error as { digest?: string })?.digest?.startsWith("NEXT_REDIRECT")) throw error;
    const { log } = await import("@/lib/log");
    log.error("content for AI agents settings save failed", { err: error });
    return { error: "Something went wrong. The error has been logged." };
  }
}
