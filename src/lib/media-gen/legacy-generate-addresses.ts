/**
 * Where an address of Media → Generate from before D-319 goes, now that its History tab is a page of its own (Media →
 * Generation history): `?tab=history` to that page, `?tab=create` (or any other tab) to Generate without the tab; the
 * other keys (job, reuse, postId…) are kept. Null when the address has no tab (nothing to move).
 */
export const GENERATE_PATH = "/admin/media/generate";
export const GENERATION_HISTORY_PATH = "/admin/media/generate/history";

export function generateTabTarget(query: Record<string, string | string[] | undefined>): string | null {
  if (query.tab === undefined) return null;
  const tab = Array.isArray(query.tab) ? query.tab[0] : query.tab;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (k !== "tab" && v !== undefined) for (const one of Array.isArray(v) ? v : [v]) q.append(k, one);
  const path = tab === "history" ? GENERATION_HISTORY_PATH : GENERATE_PATH;
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
