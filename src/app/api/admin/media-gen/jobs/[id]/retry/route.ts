import { mediaJson, mediaRoute } from "@/lib/media-gen/http";
import { retryJob } from "@/lib/media-gen/jobs";

export const dynamic = "force-dynamic";

/** The same request again, as a new job. */
export const POST = mediaRoute<{ id: string }>("repeat media generation job", { mutating: true }, async (_req, actor, { id }) => mediaJson(await retryJob(actor, id), 202));
