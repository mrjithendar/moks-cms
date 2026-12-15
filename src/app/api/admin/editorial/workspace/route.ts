import { parseWorkspaceQuery, queryWorkspace } from "@/lib/editorial/workspace";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/editorial/workspace?status=&q=&validation=&category=&type=&source=&stage=&from=&to=&author=&sort=&page=&size=
 * — the Calendar's unified list (D-305, lib/editorial/workspace.ts): one page of records with the total. The same
 * parameters as the Calendar page's address. Admins only; nothing secret is in a row.
 */
export const GET = seoRoute("editorial-workspace", {}, async (req) => {
  const sp = Object.fromEntries(new URL(req.url).searchParams.entries());
  return json(await queryWorkspace(parseWorkspaceQuery(sp)));
});
