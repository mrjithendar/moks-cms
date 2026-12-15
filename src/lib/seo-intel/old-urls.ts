/** Old /admin/seo/* paths → their CMS pages (D-86). The SEO overview is Dashboard → Search & traffic since D-320. */
const MOVED: Record<string, string> = {
  "": "/admin/traffic",
  // Search performance folded into Search & traffic (D-334): one hop, not two.
  search: "/admin/traffic",
  settings: "/admin/settings/editorial",
  "settings/mcp": "/admin/settings/ai-seo?section=mcp",
  pages: "/admin/page-insights",
  content: "/admin/content-audit",
  integrations: "/admin/settings/integrations?section=search-console",
};

export function seoRedirectTarget(rest: string[] = []): string {
  const path = rest.join("/");
  if (rest[0] === "articles" && rest[1]) return `/admin/posts/${encodeURIComponent(rest[1])}/insights`;
  if (path in MOVED) return MOVED[path]!;
  const top = ["calendar", "review", "analytics", "recommendations", "keywords", "links", "technical", "reports", "sync", "models"];
  if (rest[0] && top.includes(rest[0])) return `/admin/${rest.map(encodeURIComponent).join("/")}`;
  return "/admin";
}
