import { SectionHeading, SeeAlso } from "@/components/admin/SettingsParts";
import { Card } from "@/components/admin/ui";
import { isProductionEnv, siteUrl } from "@/config/site";
import { aiCrawlerPolicy } from "@/lib/seo/ai-crawlers";
import { robotsSettings } from "@/lib/seo/robots-settings";
import { RobotsSettings } from "./RobotsSettings";

/**
 * Settings → Editorial calendar → Robots.txt & AI crawlers (D-124): the AI crawler policy (per purpose and per crawler) and
 * extra robots.txt rules, over site.json's default, with a live preview of the file. Saved by robots-actions.ts.
 */
export default async function RobotsSection() {
  const stored = await robotsSettings();
  const defaults = aiCrawlerPolicy();
  return (
    <section aria-labelledby="robots-title" className="space-y-4">
      <SectionHeading
        id="robots-title"
        title="Robots.txt & AI crawlers"
        description="Which AI crawlers may read the site, and extra robots.txt rules for any crawler. A saved choice overrides the site's default (aiCrawlers in site.json) and applies at once on every server; Cloudflare's copy of /robots.txt is purged when purging is on. Outside production robots.txt stays open to every crawler and every page sends noindex."
        aside={
          <a href="/robots.txt" target="_blank" rel="noopener" className="link text-sm">
            Open /robots.txt ↗
          </a>
        }
      />
      <Card>
        <RobotsSettings
          initial={{ search: stored.aiCrawlers.search ?? "", training: stored.aiCrawlers.training ?? "", overrides: stored.aiCrawlers.overrides ?? {}, extraRules: stored.extraRules, confirmedBlocking: stored.confirmedBlocking }}
          defaults={{ search: defaults.search, training: defaults.training }}
          origin={siteUrl()}
          production={isProductionEnv()}
        />
      </Card>
      <SeeAlso href="/admin/technical">Insights → Technical health: the weekly audit checks the served robots.txt against these settings and requests the home page as each AI crawler</SeeAlso>
    </section>
  );
}
