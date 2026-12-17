import { z } from "zod";
import { brandHistory, previewBrand, previewInput, rollbackBrand, rollbackInput, saveBrand, saveInput } from "@/lib/lab-brand/service";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.discriminatedUnion("action", [
  saveInput.extend({ action: z.literal("save") }),
  rollbackInput.extend({ action: z.literal("rollback") }),
  previewInput.extend({ action: z.literal("preview") }),
]);

/**
 * GET /api/admin/lab/brand — the active MOKS-Labs branding settings, every saved version and the defaults (D-430).
 * Logos are listed by hash only.
 * POST `{action: "save", settings, note?}` — saves a new version and makes it active (no-op when nothing changed).
 * POST `{action: "rollback", version, note?}` — makes an earlier version active again, as a new version.
 * POST `{action: "preview", settings, background, device}` — draws the mark on a sample frame without saving anything.
 * Saving changes no published copy: approved assets are branded again with the media route's "rebrand" action.
 */
export const GET = seoRoute("lab-brand", { mutating: false }, async () => json(await brandHistory()));

export const POST = seoRoute("lab-brand-write", { mutating: true, rate: { max: 60, windowSeconds: 600 }, maxBody: 600_000 }, async (_req, ctx) => {
  const { action, ...rest } = parse(body, ctx.body ?? {});
  switch (action) {
    case "save":
      return json({ active: await saveBrand(ctx.actor, rest as z.input<typeof saveInput>) });
    case "rollback":
      return json({ active: await rollbackBrand(ctx.actor, rest as z.input<typeof rollbackInput>) });
    case "preview":
      return json(await previewBrand(rest as z.input<typeof previewInput>));
  }
});
