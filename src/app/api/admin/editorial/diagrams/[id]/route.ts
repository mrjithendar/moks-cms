import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { DRAWIO_LIMITS, DRAWIO_MIME, diagramsNetUrl } from "@/lib/diagrams/drawio";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * A draft's technical diagram as a draw.io file (D-209, the review page):
 * - GET: the .drawio file (a download), or with `?open=1` a link that opens a copy in diagrams.net (the file travels in
 *   the link's #fragment, so it never reaches a server; the media URL itself is private and diagrams.net cannot read it);
 * - POST {xml}: an edited .drawio replaces the diagram (checked, drawn again, put in the draft in place of the old one).
 */

async function drawioOf(id: string) {
  if (!UUID.test(id)) throw new SeoApiError("Diagram not found.", 404, "not_found");
  const db = await getDb();
  const [r] = rowsOf<{ asset_type: string; diagram_source: unknown }>(await db.execute(sql`select asset_type, diagram_source from seo_draft_images where id = ${id}`));
  const source = (typeof r?.diagram_source === "string" ? JSON.parse(r.diagram_source) : r?.diagram_source) as { format?: string; title?: string; drawio?: { mediaId?: string } } | null;
  if (!r || r.asset_type !== "technical_diagram") throw new SeoApiError("Diagram not found.", 404, "not_found");
  if (source?.format !== "drawio" || !source.drawio?.mediaId) throw new SeoApiError("This diagram has no draw.io file: it was drawn from an infographic spec.", 404, "no_drawio");
  const { readDrawioFile } = await import("@/lib/diagrams/service");
  return { ...(await readDrawioFile(source.drawio.mediaId)), title: source.title ?? "Diagram" };
}

export const GET = seoRoute<{ id: string }>("editorial-diagram", { auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  const f = await drawioOf(id);
  if (ctx.query.get("open") === "1") return json({ url: diagramsNetUrl(f.xml, f.title), filename: f.filename });
  return new Response(f.xml, {
    headers: { "Content-Type": `${DRAWIO_MIME}; charset=utf-8`, "Content-Disposition": `attachment; filename="${f.filename.replace(/[^\w.-]/g, "-")}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
});

const body = z.object({ xml: z.string().min(1).max(DRAWIO_LIMITS.maxBytes) });

export const POST = seoRoute<{ id: string }>("editorial-diagram-upload", { mutating: true, auditPrefix: "editorial", maxBody: 1_000_000, rate: { max: 20, windowSeconds: 300 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Diagram not found.", 404, "not_found");
  const { xml } = parse(body, ctx.body);
  const { replaceDiagramFromDrawio } = await import("@/lib/editorial/draft-images");
  return json(await replaceDiagramFromDrawio(ctx.actor, id, xml));
});
