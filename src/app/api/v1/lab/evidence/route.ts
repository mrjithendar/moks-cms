import { DesktopEvidenceInvalid, SUBMIT_SCOPE, submitDesktopEvidence } from "@/lib/lab/desktop-evidence";
import { LabEvidenceUnavailable } from "@/lib/lab/evidence-ingest";
import { PostError } from "@/lib/posts";
import { api, bodyBytes } from "../../_lib";

export const dynamic = "force-dynamic";

/** At most four images of up to ~8 MB each, base64, plus the run's text. */
const MAX_BODY = 48 * 1024 * 1024;

/**
 * POST /api/v1/lab/evidence (scope lab:evidence-submit, admins only): evidence from the worker-4 Lab desktop for one
 * draft revision (KAN-252, D-452; src/lib/lab/desktop-evidence.ts). 201 with the evidence id when accepted (replay: true
 * and the same id when it is the same request again), 422 with the reason when refused (the refusal is recorded), 400 for a body that is not a
 * submission, 503 while LAB_EVIDENCE_INGEST=off.
 */
export function POST(request: Request) {
  return api(
    request,
    SUBMIT_SCOPE,
    async (auth) => {
      if (auth.actor.role !== "admin") throw new PostError("Only an admin's key can submit Lab evidence.", 403);
      let raw: unknown;
      try {
        raw = JSON.parse((await bodyBytes(request, MAX_BODY)).toString("utf8"));
      } catch (e) {
        if (e instanceof PostError) throw e;
        throw new PostError("The request body must be JSON.", 400);
      }
      try {
        const r = await submitDesktopEvidence({ id: auth.actor.id, label: auth.actor.label }, raw);
        if (!r.ok) throw new PostError(`Refused: ${r.reason}.`, 422, [r.reason, ...(r.detail ? [r.detail] : []), ...(r.evidenceId ? [`evidence ${r.evidenceId}`] : [])]);
        return r;
      } catch (e) {
        if (e instanceof DesktopEvidenceInvalid) throw new PostError(e.message, 400, e.issues);
        if (e instanceof LabEvidenceUnavailable) throw new PostError(e.message, 503);
        throw e;
      }
    },
    201,
  );
}
