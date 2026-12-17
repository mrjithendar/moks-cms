import { z, ZodError } from "zod";
import { PostError } from "@/lib/posts";
import { CallbackError } from "@/lib/seo-agent/callbacks";
import { captureInput, registerCapture, registerRender, renderInput, type MediaDeps } from "./service";

/**
 * The Lab Manager's side of KAN-215 (D-420): the seo-agent's Lab Manager posts the captures the recipe runner made on
 * the isolated display, and the clips and GIFs the bounded FFmpeg job rendered, to
 * POST /internal/seo-agent/lab/experiments/:id/media with the callback token. The same checks as the admin route run
 * (registerCapture / registerRender): unsafe captures are recorded quarantined without their bytes, and nothing is
 * approved or copied to R2 here. Approval stays a person's step in the admin.
 */
export const LAB_MANAGER_ACTOR = { id: null, label: "Lab Manager (seo-agent)" } as const;

const body = z.discriminatedUnion("action", [captureInput.extend({ action: z.literal("capture") }), renderInput.extend({ action: z.literal("render") })]);

export async function labMediaCallback(experimentId: string, raw: unknown, deps: MediaDeps = {}) {
  if (!/^[a-z0-9-]{3,48}$/.test(experimentId)) throw new CallbackError("Unknown experiment.", 404, "not_found");
  try {
    const { action, ...rest } = body.parse(raw ?? {});
    return action === "capture"
      ? await registerCapture(LAB_MANAGER_ACTOR, experimentId, rest as z.input<typeof captureInput>, deps)
      : await registerRender(LAB_MANAGER_ACTOR, experimentId, rest as z.input<typeof renderInput>, deps);
  } catch (e) {
    if (e instanceof ZodError) throw new CallbackError(`Invalid media: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`.slice(0, 500), 400, "invalid");
    if (e instanceof PostError) throw new CallbackError(e.message.slice(0, 500), e.status, e.status === 404 ? "not_found" : e.status === 503 ? "unavailable" : "media");
    throw e;
  }
}
