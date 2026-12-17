import { z, ZodError } from "zod";
import { PostError } from "@/lib/posts";
import { CallbackError } from "@/lib/seo-agent/callbacks";
import { LAB_MANAGER_ACTOR } from "@/lib/lab-experiments/media/callback";
import { motionBrandedInput, motionMaster, motionSpec, motionSpecInput, pendingMotion, registerBrandedMotion } from "./motion";

/**
 * POST /internal/seo-agent/lab/media/brand (D-432): the Lab Manager's FFmpeg pass over clips and recordings. With the
 * callback token it can list what needs a branded copy for the active branding (`pending`), read one private master
 * (`master`), ask what to draw (`spec`) and send the branded copy or the reason it failed (`branded`). Nothing is
 * published here: a reviewer's approval or regeneration publishes, as for every Lab visual.
 */
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pending"), limit: z.number().int().min(1).max(50).optional() }).strict(),
  z.object({ action: z.literal("master"), experimentId: z.string().regex(/^[a-z0-9-]{3,48}$/), assetId: z.string().uuid() }).strict(),
  motionSpecInput.extend({ action: z.literal("spec") }),
  motionBrandedInput.extend({ action: z.literal("branded") }),
]);

function withoutAction<T extends { action: string }>(input: T): Omit<T, "action"> {
  const copy: Partial<T> = { ...input };
  delete copy.action;
  return copy as Omit<T, "action">;
}

export async function labMotionBrandCallback(raw: unknown) {
  try {
    const input = body.parse(raw ?? {});
    switch (input.action) {
      case "pending":
        return { pending: await pendingMotion(input.limit ?? 20) };
      case "master":
        return await motionMaster(input.experimentId, input.assetId);
      case "spec":
        return await motionSpec(withoutAction(input));
      case "branded":
        return await registerBrandedMotion(LAB_MANAGER_ACTOR, withoutAction(input));
    }
  } catch (e) {
    if (e instanceof ZodError) throw new CallbackError(`Invalid request: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`.slice(0, 500), 400, "invalid");
    if (e instanceof PostError) throw new CallbackError(e.message.slice(0, 500), e.status, e.status === 404 ? "not_found" : e.status === 503 ? "unavailable" : "media");
    throw e;
  }
}
