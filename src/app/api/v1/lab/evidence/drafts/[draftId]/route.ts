import { desktopDraftTicket, SUBMIT_SCOPE } from "@/lib/lab/desktop-evidence";
import { PostError } from "@/lib/posts";
import { api } from "../../../../_lib";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/lab/evidence/drafts/{draftId} (scope lab:evidence-submit): the draft's status and current revision
 * ("sha256:" + SHA-256 of its body), so a desktop run can name the exact revision it was run for (KAN-252, D-452).
 * Nothing of the draft's text is returned.
 */
export async function GET(request: Request, { params }: { params: Promise<{ draftId: string }> }) {
  const { draftId } = await params;
  return api(request, SUBMIT_SCOPE, async (auth) => {
    if (auth.actor.role !== "admin") throw new PostError("Only an admin's key can read Lab draft revisions.", 403);
    const ticket = await desktopDraftTicket(draftId);
    if (!ticket) throw new PostError("No such draft.", 404);
    return ticket;
  });
}
