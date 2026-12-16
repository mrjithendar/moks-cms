import { runnerApi } from "@/lib/lab-runner/http";
import { heartbeat, readJson } from "@/lib/lab-runner/registry";

export const dynamic = "force-dynamic";

/** POST /api/v1/lab/runner/heartbeat (runner credential) — state, version and capabilities (D-404). */
export function POST(request: Request) {
  return runnerApi(request, async (runner) => heartbeat(runner, await readJson(request)));
}
