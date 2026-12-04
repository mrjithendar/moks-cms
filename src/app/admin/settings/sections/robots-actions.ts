"use server";

import { revalidatePath } from "next/cache";
import { adminActor } from "@/lib/admin";
import { PostError } from "@/lib/posts";
import { AI_CRAWLERS } from "@/lib/seo/ai-crawlers";
import { saveRobotsSettings } from "@/lib/seo/robots-settings";
import { settingsCategoryHref } from "@/lib/settings-areas";

export type RobotsFormState = { ok?: string; error?: string; issues?: string[]; confirmedBlocking?: string[] };

/** Settings → Editorial calendar → Robots.txt & AI crawlers (RobotsSettings.tsx). Admins only; the checks are saveRobotsSettings's. */
export async function saveRobotsAction(_prev: RobotsFormState, form: FormData): Promise<RobotsFormState> {
  const actor = await adminActor();
  const text = (k: string) => String(form.get(k) ?? "");
  try {
    const saved = await saveRobotsSettings(actor, {
      search: text("search"),
      training: text("training"),
      overrides: Object.fromEntries(AI_CRAWLERS.map((c) => [c.token, text(`override.${c.token}`)])),
      extraRules: text("extraRules"),
      confirmBlocking: form.get("confirmBlocking") === "true",
    });
    revalidatePath(settingsCategoryHref("editorial"));
    return { ok: "Saved. /robots.txt serves it now; Cloudflare's copy is purged when purging is on (Settings → System → Cloudflare cache).", confirmedBlocking: saved.confirmedBlocking };
  } catch (error) {
    if (error instanceof PostError) return { error: error.message, issues: error.issues };
    if ((error as { digest?: string })?.digest?.startsWith("NEXT_REDIRECT")) throw error;
    const { log } = await import("@/lib/log");
    log.error("robots settings save failed", { err: error });
    return { error: "Something went wrong. The error has been logged." };
  }
}
