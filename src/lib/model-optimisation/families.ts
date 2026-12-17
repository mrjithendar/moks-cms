import { z } from "zod";
import familiesFile from "./families.json";

/**
 * Task families and their configuration owners (KAN-220, D-425): families.json, reviewed in Git. Pure.
 */

export const FAMILY_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
/** A model alias or reference, prompt version, toolchain, region or resource size label. */
export const CONFIG_REF = /^[A-Za-z0-9][A-Za-z0-9@._:/+-]{0,119}$/;

export const familySchema = z
  .object({
    id: z.string().regex(FAMILY_ID),
    title: z.string().min(5).max(120),
    owner: z.object({ kind: z.enum(["runtime_setting", "git"]), ref: z.string().min(3).max(200), how: z.string().min(10).max(400) }).strict(),
    allowedRegions: z.array(z.string().regex(CONFIG_REF)).max(20),
  })
  .strict();
export type Family = z.infer<typeof familySchema>;

export const familiesFileSchema = z
  .object({ schema: z.literal("moks.model-optimisation.families/1"), about: z.string(), families: z.array(familySchema).max(50) })
  .strict()
  .superRefine((f, ctx) => {
    const seen = new Set<string>();
    for (const [i, fam] of f.families.entries()) {
      if (seen.has(fam.id)) ctx.addIssue({ code: "custom", path: ["families", i, "id"], message: `duplicate family ${fam.id}` });
      seen.add(fam.id);
    }
  });

/** The reviewed families in Git. */
export const FAMILIES: Family[] = familiesFileSchema.parse(familiesFile).families;

export function familyOf(id: string, families: Family[] = FAMILIES): Family | null {
  return families.find((f) => f.id === id) ?? null;
}
