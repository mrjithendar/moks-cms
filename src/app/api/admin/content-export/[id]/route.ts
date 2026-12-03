import { exportRun, exportView } from "@/lib/content-export/jobs";
import { handleErrors } from "@/lib/http-errors";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/content-export/{id}: how far an export with media files is, for the progress panel of Admin → Tools →
 * Export & import, which asks every few seconds while it runs. Admins only; it says what runs and how far it is, never
 * where the archive is.
 */
export const GET = handleErrors("content export status", async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return Response.json({ error: "forbidden" }, { status: 403 });
  const run = await exportRun((await params).id);
  if (!run) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json({ export: exportView(run) }, { headers: { "Cache-Control": "no-store" } });
});
