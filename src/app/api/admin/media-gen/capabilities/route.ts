import { mediaCapabilities } from "@/lib/media-gen/capabilities";
import { mediaJson, mediaRoute } from "@/lib/media-gen/http";

export const dynamic = "force-dynamic";

/** What image and video generation offer here (read from LiteLLM): the workspace shows only these controls. */
export const GET = mediaRoute("media generation capabilities", {}, async () => mediaJson(await mediaCapabilities()));
