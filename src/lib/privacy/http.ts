import "server-only";
import { sameOrigin } from "../practice/http";
import { readBodyText } from "../read-body";
import type { PersonalData } from "./service";

/**
 * Route plumbing for the two export downloads (/api/account/export, /api/admin/privacy/export). Both are POST from this
 * site only (Origin check, as the other JSON APIs), so a link or a prefetch can never start an export, and the response
 * is never cached.
 */
export { sameOrigin };

const NO_STORE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" };

export const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

/** The JSON body's `email`, or "" (an invalid address is reported by subjectFor). */
export async function emailFromBody(req: Request): Promise<string> {
  try {
    const body = JSON.parse(await readBodyText(req, 2_000)) as { email?: unknown };
    return typeof body.email === "string" ? body.email : "";
  } catch {
    return "";
  }
}

/** The export as a file download. */
export function personalDataResponse(data: PersonalData): Response {
  const stamp = data.exportedAt.slice(0, 10);
  return new Response(JSON.stringify(data, null, 2), {
    headers: { ...NO_STORE, "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="personal-data-${stamp}.json"` },
  });
}
