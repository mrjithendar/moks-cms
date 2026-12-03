import { storageReady } from "../storage";
import { offeredDestinations } from "../video-destinations";
import { mediaGateway } from "./litellm";
import type { GenerateOptions } from "@/components/admin/GenerateImageDialog";

/**
 * Whether the editors show their Generate buttons: a quick check (LiteLLM configured, media storage ready) without a
 * call to LiteLLM, so an editor page never waits for it. The dialog then asks what the models offer. Infographics
 * (D-141) are drawn by the site: they need storage only, and LiteLLM's text models only to draft their content.
 */
export async function generationOptions(): Promise<GenerateOptions> {
  const env = await (await import("../runtime-settings")).effectiveEnv();
  const storage = await storageReady();
  const reason = !mediaGateway(env)
    ? "Image generation needs LiteLLM: set LITELLM_BASE_URL and LITELLM_API_KEY for the web app."
    : !storage
      ? "Configure media storage (R2) first."
      : undefined;
  const destinations = offeredDestinations(env, storage);
  return {
    enabled: !reason,
    reason,
    video: { enabled: !reason, reason, destinations: destinations.some((d) => d.id !== "r2") ? destinations : [] },
    // Drafting: the Visual crew with the SEO agent (D-142), else the web app's own LiteLLM key.
    infographic: { enabled: storage, reason: storage ? undefined : "Infographics are kept in the media library: configure media storage (R2) first.", draft: await (await import("../infographics/jobs")).infographicDraftAvailable(env) },
  };
}

/** For status rows (dashboard, appearance, health): the image alias this site asks LiteLLM for, or null when off. */
export async function imageAlias(): Promise<string | null> {
  const env = await (await import("../runtime-settings")).effectiveEnv();
  return mediaGateway(env)?.imageModel ?? null;
}
