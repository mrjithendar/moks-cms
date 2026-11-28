import { mediaJson, mediaRoute } from "@/lib/media-gen/http";
import { cancelJob } from "@/lib/media-gen/jobs";

export const dynamic = "force-dynamic";

export const POST = mediaRoute<{ id: string }>("cancel media generation job", { mutating: true }, async (_req, actor, { id }) => mediaJson(await cancelJob(actor, id)));
