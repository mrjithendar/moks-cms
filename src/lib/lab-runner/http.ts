import { reportError, routeFields } from "@/lib/http-errors";
import { PostError } from "@/lib/posts";
import { authenticateRunner, type LabRunnerRow } from "./registry";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * JSON responses for the runner's own routes (/api/v1/lab/runner/*), authenticated by the runner credential `lr_…`,
 * in the same shape as the rest of /api/v1: `{data}` or `{error: {message, issues}}`. Unknown errors are logged and
 * never leak details.
 */
export async function runnerApi(request: Request, fn: (runner: LabRunnerRow) => Promise<unknown> | unknown): Promise<Response> {
  try {
    const runner = await authenticateRunner(request.headers.get("authorization"));
    const data = await fn(runner);
    return data === undefined ? new Response(null, { status: 204, headers: NO_STORE }) : Response.json({ data }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof PostError) {
      const headers: Record<string, string> = { ...NO_STORE };
      if (error.status === 401) headers["WWW-Authenticate"] = "Bearer";
      if (error.status === 429) headers["Retry-After"] = "60";
      return Response.json({ error: { message: error.message, issues: error.issues } }, { status: error.status, headers });
    }
    const ref = reportError("lab runner request failed", error, routeFields(request));
    return Response.json({ error: { message: "Internal error.", code: "internal", reference: ref.reference } }, { status: 500, headers: NO_STORE });
  }
}
