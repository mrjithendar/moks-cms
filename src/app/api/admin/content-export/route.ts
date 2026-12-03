import { actorOf } from "@/lib/admin";
import { audit } from "@/lib/audit";
import { buildExport, streamExport } from "@/lib/content-export/export";
import { ExportOptionsError, optionsFromParams } from "@/lib/content-export/format";
import { DEMO_READ_ONLY_MESSAGE } from "@/lib/demo";
import { handleErrors } from "@/lib/http-errors";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/content-export?scopes=blog,pages&statuses=published&from=2026-01-01&to=2026-06-30&variant=markdown:
 * the content export without media files (D-138, docs/CONTENT_EXPORT.md), streamed as a zip as it is written; nothing
 * is stored. An export with media files is a background job (Admin → Tools → Export & import). Admins only, never a
 * demo account (drafts and members-only bodies are in it); audited with the options and counts.
 */
export const GET = handleErrors("content export", async (request: Request) => {
  const user = await getSessionUser();
  if (user?.demo) return new Response(DEMO_READ_ONLY_MESSAGE, { status: 403 });
  if (!user || user.role !== "admin") return new Response("Only admins can export content.", { status: 403 });
  const params = new URL(request.url).searchParams;
  let options;
  try {
    options = optionsFromParams((name) => params.getAll(name));
  } catch (error) {
    if (error instanceof ExportOptionsError) return new Response(error.message, { status: 400 });
    throw error;
  }
  const built = await buildExport({ ...options, includeMedia: false });
  await audit(actorOf(user), "content.export", built.name, { ...built.options, includeMedia: false, counts: built.counts });
  return new Response(streamExport(built), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${built.name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
    },
  });
});
