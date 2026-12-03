import { handleErrors } from "@/lib/http-errors";
import { personalDataResponse, refuse, sameOrigin } from "@/lib/privacy/http";
import { exportPersonalData, subjectOfUser } from "@/lib/privacy/service";
import { hit } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * POST → everything the site stores about the signed-in person, as a JSON download (Account settings → Your data).
 * Never stored: the request is recorded and audited with counts only (lib/privacy, D-139).
 */
export const POST = handleErrors("personal data export", async (request: Request) => {
  if (!sameOrigin(request)) return refuse(403, "Cross-site request refused.");
  const user = await getSessionUser();
  if (!user) return refuse(401, "Your session has expired. Sign in again to download your data.");
  // Ten an hour: a security limit on a heavy request, not a quota.
  if (!(await hit(`privacy-export:${user.id}`, 10, 3600))) return refuse(429, "Too many downloads in a short time. Try again in an hour.");
  const data = await exportPersonalData(subjectOfUser(user), { requestedBy: "self", actor: { id: user.id, label: user.email } });
  return personalDataResponse(data);
});
