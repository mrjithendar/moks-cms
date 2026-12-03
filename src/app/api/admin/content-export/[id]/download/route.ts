import { actorOf } from "@/lib/admin";
import { DOWNLOAD_LINK_SECONDS, exportDownloadUrl } from "@/lib/content-export/jobs";
import { DEMO_READ_ONLY_MESSAGE } from "@/lib/demo";
import { handleErrors } from "@/lib/http-errors";
import { PostError } from "@/lib/posts";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/content-export/{id}/download: a new presigned link to a finished export with media files, valid for
 * DOWNLOAD_LINK_SECONDS (15 minutes), as a redirect, so the archive comes straight from the bucket. Each click is
 * audited. Admins only, never a demo account.
 */
export const GET = handleErrors("content export download", async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (user?.demo) return new Response(DEMO_READ_ONLY_MESSAGE, { status: 403 });
  if (!user || user.role !== "admin") return new Response("Only admins can download content exports.", { status: 403 });
  try {
    const url = await exportDownloadUrl(actorOf(user), (await params).id);
    return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "X-Link-Expires-In": String(DOWNLOAD_LINK_SECONDS) } });
  } catch (error) {
    if (error instanceof PostError) return new Response(error.message, { status: error.status });
    throw error;
  }
});
