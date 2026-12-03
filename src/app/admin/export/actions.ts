"use server";

import { actorOf, run, type ActionResult } from "@/lib/admin";
import { cancelExport, requestExport } from "@/lib/content-export/jobs";
import { ExportOptionsError, optionsFromParams } from "@/lib/content-export/format";
import { importContent, type ImportReport } from "@/lib/content-export/import";
import { DEMO_READ_ONLY_MESSAGE } from "@/lib/demo";
import { flash } from "@/lib/flash";
import { PostError } from "@/lib/posts";
import { requireRole } from "@/lib/session";

/** Admin → Tools → Export & import (D-138). Every action is an admin's (never a demo account's) and is audited by lib/content-export. */
async function exportAdmin() {
  const user = await requireRole("admin");
  if (user.demo) throw new PostError(DEMO_READ_ONLY_MESSAGE, 403);
  return actorOf(user);
}

/** An export with media files: queued as a background job; the page then shows its progress. */
export async function startExportAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const actor = await exportAdmin();
    let options;
    try {
      options = optionsFromParams((name) => form.getAll(name).map(String));
    } catch (error) {
      if (error instanceof ExportOptionsError) throw new PostError("The export options are not valid.", 400, error.issues);
      throw error;
    }
    return requestExport(actor, { ...options, includeMedia: true });
  }, (r) => ({ ok: true, id: r.id, message: "Export queued: it starts within 15 seconds and this page shows its progress." }));
}

export async function cancelExportAction(form: FormData) {
  await flash("/admin/export", async () => {
    const r = await cancelExport(await exportAdmin(), String(form.get("id") ?? ""));
    return r === "cancelled" ? "Cancelled before it started." : "Asked to stop: it stops at its next file.";
  });
}

export type ImportState = { report?: ImportReport; error?: string; issues?: string[] } | null;

/** The zip arrives as a form upload (the server-action body limit applies, next.config.ts) and is imported at once. */
export async function importContentAction(_prev: ImportState, form: FormData): Promise<ImportState> {
  try {
    const actor = await exportAdmin();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "Choose the .zip of a content export." };
    const report = await importContent(actor, new Uint8Array(await file.arrayBuffer()), file.name);
    return { report };
  } catch (error) {
    if (error instanceof PostError) return { error: error.message, issues: error.issues };
    if ((error as { digest?: string })?.digest?.startsWith("NEXT_REDIRECT")) throw error;
    const { log } = await import("@/lib/log");
    log.error("content import failed", { operation: "content_import", err: error });
    return { error: "Something went wrong. The error has been logged." };
  }
}
