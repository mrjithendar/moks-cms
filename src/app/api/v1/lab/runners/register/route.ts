import { runnerApiRetired } from "@/lib/lab-runner/http";
import { readJson, registerRunner } from "@/lib/lab-runner/registry";
import { api } from "../../../_lib";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/lab/runners/register (scope lab:runner-enroll, admins only) — registers the MOKS Lab runner and answers
 * with its own credential, once (docs/engineering/lab-runner-protocol.md, D-404). 409 while another runner is
 * registered. Retired by D-405: answers 410 (see runnerApiRetired).
 */
export function POST(request: Request) {
  return runnerApiRetired() ?? api(request, "lab:runner-enroll", async (auth) => registerRunner(auth, await readJson(request)), 201);
}
