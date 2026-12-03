import { actorOf } from "@/lib/admin";
import { DEMO_READ_ONLY_MESSAGE } from "@/lib/demo";
import { handleErrors } from "@/lib/http-errors";
import { emailFromBody, personalDataResponse, refuse, sameOrigin } from "@/lib/privacy/http";
import { exportPersonalData, subjectFor } from "@/lib/privacy/service";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * POST { email } → everything the site stores about that address (its account, and records filed under it), as a JSON
 * download for an admin acting on a person's request (Admin → Privacy requests). Never stored; recorded and audited
 * with counts only. Never for a demo account, which otherwise sees what an admin sees.
 */
export const POST = handleErrors("admin personal data export", async (request: Request) => {
  if (!sameOrigin(request)) return refuse(403, "Cross-site request refused.");
  const user = await getSessionUser();
  if (user?.demo) return refuse(403, DEMO_READ_ONLY_MESSAGE);
  if (!user || user.role !== "admin") return refuse(403, "Only admins can export a person's data.");
  const { subject } = await subjectFor(await emailFromBody(request));
  const data = await exportPersonalData(subject, { requestedBy: "admin", actor: actorOf(user) });
  return personalDataResponse(data);
});
