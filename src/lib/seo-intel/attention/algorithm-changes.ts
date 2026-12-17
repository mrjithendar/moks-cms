import { z } from "zod";
import file from "./algorithm-changes.json";

/**
 * KAN-222 (D-427): documented search engine updates, kept in Git and reviewed in a pull request before they are added.
 * The list ships empty: an entry needs the name and dates exactly as the search engine's own announcement gives them and
 * that announcement's address, so nothing is ever filled in from memory. The attention scan shows an entry whose dates
 * overlap a decline as a possible correlation only, never as the cause.
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
export const algorithmChangeSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,80}$/),
    /** The update's name as the announcement gives it. */
    name: z.string().trim().min(3).max(120),
    engine: z.enum(["google", "bing"]),
    start: day,
    /** Last day of the roll-out as announced; null while the announcement gives none (treated as one day). */
    end: day.nullable(),
    /** The announcement itself (https). */
    source: z.string().url().startsWith("https://"),
    /** Who reviewed the entry (a GitHub login), and when. */
    reviewedBy: z.string().trim().min(2).max(80),
    reviewedOn: day,
  })
  .refine((c) => c.end === null || c.end >= c.start, "The end is before the start.");
export type AlgorithmChange = z.infer<typeof algorithmChangeSchema>;

export const algorithmChangesFile = z.object({ version: z.number().int().min(1), note: z.string().optional(), changes: z.array(algorithmChangeSchema).max(500) });

/** The reviewed list in Git (parsed once; an invalid file fails here, and in CI's test, rather than showing wrong dates). */
export const ALGORITHM_CHANGES = algorithmChangesFile.parse(file);
