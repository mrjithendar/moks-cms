import "server-only";
import { site } from "@/config/site";
import { audit } from "../audit";
import { storeUpload, updateMediaDetails } from "../media";
import type { Actor } from "../posts";
import { PostError } from "../posts";
import { recordInfographicRender, recordMediaAssetStored } from "../metrics";
import { hit } from "../rate-limit";
import { renderInfographic, RenderError } from "./render";
import { altFor, layoutOf, specProblems, textEquivalent, type InfographicSpec } from "./spec";

/**
 * Preview and keep an infographic (D-141). The spec comes from the author's dialog (drafted by AI or written by hand,
 * then edited): it is validated again here, drawn by the web app and, when kept, stored in the media library like an
 * upload, with its alt text, a full text equivalent in the description and the tag "infographic".
 */

const staff = (a: Actor) => a.role === "admin" || a.role === "author";
const PREVIEW_RATE = { max: 60, windowSeconds: 300 };

function validSpec(raw: unknown): InfographicSpec {
  const { spec, problems } = specProblems(raw);
  if (!spec) throw new PostError("Check the infographic.", 400, problems);
  return spec;
}

async function draw(spec: InfographicSpec): Promise<Buffer> {
  const started = performance.now();
  try {
    const png = await renderInfographic(spec, site.name);
    recordInfographicRender(spec.shape, "ok", (performance.now() - started) / 1000);
    return png;
  } catch (e) {
    recordInfographicRender(spec.shape, "error", (performance.now() - started) / 1000);
    if (e instanceof RenderError) throw new PostError(`${e.message}. Shorten the longest texts and try again.`, 422);
    throw e;
  }
}

export type PreviewDeps = { rateLimit?: (key: string, max: number, windowSeconds: number) => Promise<boolean> };

/** The PNG of a spec, not stored (the dialog's Preview). */
export async function previewInfographic(actor: Actor, raw: unknown, deps: PreviewDeps = {}): Promise<Buffer> {
  if (!staff(actor)) throw new PostError("Not allowed.", 403);
  const spec = validSpec(raw);
  if (!(await (deps.rateLimit ?? hit)(`infographic-preview:${actor.id}`, PREVIEW_RATE.max, PREVIEW_RATE.windowSeconds))) throw new PostError("Too many previews in a few minutes. Wait a little and try again.", 429);
  return draw(spec);
}

export type SavedInfographic = { mediaId: string; src: string; width: number; height: number; alt: string };

/** Draw the spec and keep it in the media library (folder `context`). */
export async function saveInfographic(actor: Actor, body: { spec?: unknown; alt?: unknown; context?: unknown }): Promise<SavedInfographic> {
  if (!staff(actor)) throw new PostError("Not allowed.", 403);
  const spec = validSpec(body.spec);
  const alt = (typeof body.alt === "string" && body.alt.trim() ? body.alt : altFor(spec)).replace(/\s+/g, " ").trim().slice(0, 300);
  const context = typeof body.context === "string" && body.context.trim() ? body.context.trim().slice(0, 200) : "library";
  const png = await draw(spec);
  const stored = await storeUpload({ name: `${spec.title || "infographic"} infographic.png`, bytes: png }, alt, actor.id, context);
  if (!stored.ok) throw new PostError(stored.error, 409);
  const description = `${textEquivalent(spec)}\n\nInfographic drawn by the site from structured text (${layoutOf(spec.layout).label}); its words and numbers are exactly the ones above, not AI-drawn.`;
  await updateMediaDetails(actor, stored.id, { alt, title: `Infographic: ${spec.title}`.slice(0, 200), caption: "", description, tags: `infographic, ${spec.layout}` });
  await audit(actor, "media.infographic", stored.id, { layout: spec.layout, shape: spec.shape, items: spec.items.length });
  recordMediaAssetStored("infographic_generation");
  return { mediaId: stored.id, src: stored.src, width: stored.width, height: stored.height, alt };
}
