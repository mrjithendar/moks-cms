import { requestInfographicDraft } from "@/lib/infographics/jobs";
import { LAYOUT_IDS, SHAPE_IDS, THEME_IDS, type LayoutId, type ShapeId, type ThemeId } from "@/lib/infographics/spec";
import { mediaJson, mediaRoute } from "@/lib/media-gen/http";

export const dynamic = "force-dynamic";

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list.includes(v as T) ? (v as T) : undefined);

/**
 * POST {title, summary, body, focus, layout, shape, theme}: draft an infographic's content from the article or page
 * being edited (its current text, saved or not). With the SEO agent: 202 {mode: "crew", job}, the Visual crew drafts it
 * in image_generation_flow and the dialog follows the job (D-142). Without it: 200 {mode: "direct", spec, …} from one
 * text-model call (D-141). Nothing is drawn or stored in the media library.
 */
export const POST = mediaRoute("draft infographic", { mutating: true }, async (req, actor) => {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return mediaJson({ error: "Bad request." }, 400);
  const r = await requestInfographicDraft(actor, {
    title: str(b.title, 300),
    summary: str(b.summary, 1000),
    body: str(b.body, 200_000),
    focus: str(b.focus, 600),
    layout: b.layout === "auto" ? "auto" : oneOf<LayoutId>(b.layout, LAYOUT_IDS),
    shape: oneOf<ShapeId>(b.shape, SHAPE_IDS),
    theme: oneOf<ThemeId>(b.theme, THEME_IDS),
  });
  return mediaJson(r, r.mode === "crew" ? 202 : 200);
});
