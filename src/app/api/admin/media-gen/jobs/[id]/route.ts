import { mediaJson, mediaRoute } from "@/lib/media-gen/http";
import { jobDetail } from "@/lib/media-gen/jobs";

export const dynamic = "force-dynamic";

/** One job: its state, progress, brief, prompt and results. */
export const GET = mediaRoute<{ id: string }>("media generation job status", {}, async (_req, actor, { id }) => mediaJson(await jobDetail(actor, id)));
