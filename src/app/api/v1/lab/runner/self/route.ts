import { runnerApi } from "@/lib/lab-runner/http";
import { self } from "@/lib/lab-runner/registry";

export const dynamic = "force-dynamic";

/** GET /api/v1/lab/runner/self (runner credential) — the runner's own record as the site keeps it (D-404). */
export function GET(request: Request) {
  return runnerApi(request, (runner) => self(runner));
}
