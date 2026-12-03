"use server";

import { revalidatePath } from "next/cache";
import { staffActor } from "@/lib/admin";
import { acceptAltSuggestion, altRunStatus, cancelAltRun, pendingSuggestion, rejectAltSuggestion, startAltRun, suggestAltText, type AltRun, type AltSuggestion } from "@/lib/media-gen/alt-text";
import { PostError } from "@/lib/posts";

/**
 * AI alt text in the media library (D-132): the Suggest alt text button, the review queue's Accept and Reject, and
 * the bulk run. Every action checks the signed-in staff member here; the service checks the role again (bulk runs:
 * admins only). Suggestions are never written to an image until Accept.
 */

export type AltResult<T> = { ok: true; value: T; message?: string } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function attempt<T>(fn: () => Promise<T>, message?: string): Promise<AltResult<T>> {
  try {
    return { ok: true, value: await fn(), ...(message ? { message } : {}) };
  } catch (error) {
    if (error instanceof PostError) return { ok: false, error: error.message };
    throw error;
  }
}

const id = (v: unknown) => {
  if (typeof v !== "string" || !UUID.test(v)) throw new PostError("Not found.", 404);
  return v;
};

const refresh = () => {
  revalidatePath("/admin/media");
  revalidatePath("/admin/media/alt-text");
};

export async function suggestAltTextAction(mediaId: string): Promise<AltResult<AltSuggestion>> {
  const actor = await staffActor();
  return attempt(() => suggestAltText(actor, id(mediaId)));
}

export async function pendingAltSuggestionAction(mediaId: string): Promise<AltSuggestion | null> {
  await staffActor();
  return typeof mediaId === "string" && UUID.test(mediaId) ? pendingSuggestion(mediaId) : null;
}

export async function acceptAltSuggestionAction(suggestionId: string, text: string): Promise<AltResult<{ mediaId: string; alt: string }>> {
  const actor = await staffActor();
  const r = await attempt(() => acceptAltSuggestion(actor, id(suggestionId), typeof text === "string" ? text : undefined), "Alt text saved.");
  if (r.ok) refresh();
  return r;
}

export async function rejectAltSuggestionAction(suggestionId: string): Promise<AltResult<null>> {
  const actor = await staffActor();
  const r = await attempt(async () => {
    await rejectAltSuggestion(actor, id(suggestionId));
    return null;
  }, "Suggestion rejected.");
  if (r.ok) refresh();
  return r;
}

export async function startAltRunAction(): Promise<AltResult<AltRun>> {
  const actor = await staffActor();
  const r = await attempt(() => startAltRun(actor));
  if (r.ok) refresh();
  return r;
}

export async function cancelAltRunAction(): Promise<AltResult<AltRun | null>> {
  const actor = await staffActor();
  const r = await attempt(() => cancelAltRun(actor), "The run stops after the image it is on.");
  if (r.ok) refresh();
  return r;
}

export async function altRunStatusAction(): Promise<{ run: AltRun | null; pending: number; missing: number }> {
  await staffActor();
  return altRunStatus();
}
