import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  EDITORIAL_MODES,
  EditorialModeConflict,
  getStoredEditorialSettings,
  setMode,
} from "@/lib/editorial/settings";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const modeOf = (s: Awaited<ReturnType<typeof getStoredEditorialSettings>>) => ({
  mode: s.mode,
  version: s.modeVersion,
  changedAt: s.modeChangedAt,
  changedBy: s.modeChangedBy,
  reason: s.modeReason,
});

/** GET /api/admin/editorial/mode — the editorial emergency control's mode and its version (KAN-162, D-395). */
export const GET = seoRoute(
  "editorial-mode",
  { auditPrefix: "editorial" },
  async () => json(modeOf(await getStoredEditorialSettings())),
);

/**
 * POST /api/admin/editorial/mode — `{ mode, version, reason? }` sets the emergency control (Editorial → Calendar →
 * Emergency control): normal, drain (no new runs; running ones finish), stop (no new runs; running ones end at their
 * next step) or approval_only (every post waits for a person). Admins only, compare-and-set on `version` (409 when
 * another admin changed it first), audit-logged as editorial.mode in the same transaction as the change.
 */
export const POST = seoRoute(
  "editorial-mode",
  {
    mutating: true,
    rate: { max: 20, windowSeconds: 600 },
    auditPrefix: "editorial",
  },
  async (_req, ctx) => {
    const b = parse(
      z.object({
        mode: z.enum(EDITORIAL_MODES),
        version: z.number().int().min(0),
        reason: z.string().trim().max(300).default(""),
      }),
      ctx.body ?? {},
    );
    let result: Awaited<ReturnType<typeof setMode>>;
    try {
      result = await setMode(b.mode, b.version, b.reason, {
        id: ctx.actor.id,
        label: ctx.actor.label,
      });
    } catch (e) {
      if (e instanceof EditorialModeConflict)
        return json(
          { error: e.message, code: "conflict", current: e.current },
          409,
        );
      throw e;
    }
    const { after, changed } = result;
    revalidatePath("/admin/calendar");
    return json({ ...modeOf(after), changed });
  },
);
