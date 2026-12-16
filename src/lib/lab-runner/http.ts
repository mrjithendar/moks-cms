import { reportError, routeFields } from "@/lib/http-errors";
import { PostError } from "@/lib/posts";
import { authenticateRunner, type LabRunnerRow } from "./registry";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * D-405 (KAN-190, Phase 17.1) retired the standalone runner: Lab execution runs as Kubernetes Jobs on the dedicated
 * linux-lab worker, so nothing registers or heartbeats here. The routes answer 410 unless LAB_RUNNER_API_ENABLED is
 * "1" (tests only; no deployment sets it). The code and table `lab_runner` stay until Phase 19 reconciles the registry
 * into execution targets, and Phase 25 decides on removal with the owner.
 */
export function runnerApiRetired(): Response | null {
  if (process.env.LAB_RUNNER_API_ENABLED === "1") return null;
  return Response.json(
    { error: { message: "The standalone Lab runner API is retired (decision D-405); Lab jobs run on the linux-lab Kubernetes worker.", code: "retired" } },
    { status: 410, headers: NO_STORE },
  );
}

/**
 * JSON responses for the runner's own routes (/api/v1/lab/runner/*), authenticated by the runner credential `lr_…`,
 * in the same shape as the rest of /api/v1: `{data}` or `{error: {message, issues}}`. Unknown errors are logged and
 * never leak details.
 */
export async function runnerApi(request: Request, fn: (runner: LabRunnerRow) => Promise<unknown> | unknown): Promise<Response> {
  const retired = runnerApiRetired();
  if (retired) return retired;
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
