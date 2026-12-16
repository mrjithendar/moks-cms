import { runnerApi } from "@/lib/lab-runner/http";
import { unregister } from "@/lib/lab-runner/registry";

export const dynamic = "force-dynamic";

/** POST /api/v1/lab/runner/unregister (runner credential) — the credential stops working at once (D-404). */
export function POST(request: Request) {
  return runnerApi(request, async (runner) => {
    await unregister(runner);
    return undefined;
  });
}
