import { headers } from "next/headers";
import { isIndexableHost } from "@/config/site";
import { servedRobotsTxt } from "@/lib/seo/robots-settings";

// Read per request: the AI crawler policy and extra rules are admin settings (Settings → Editorial calendar → Robots.txt &
// AI crawlers); a save clears them on every replica and purges Cloudflare's copy of /robots.txt.
export const dynamic = "force-dynamic";

export async function GET() {
  const host = (await headers()).get("host");
  return new Response(await servedRobotsTxt(isIndexableHost(host)), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
