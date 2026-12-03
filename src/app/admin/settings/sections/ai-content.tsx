import { SectionHeading, SeeAlso } from "@/components/admin/SettingsParts";
import { Card } from "@/components/admin/ui";
import { absoluteUrl, siteUrl } from "@/config/site";
import { getPublishedContent } from "@/lib/content";
import { agentAccess } from "@/lib/seo/agent-access";
import { markdownPath } from "@/lib/seo/agent-request";
import { agentContentSettings, LLMS_FULL_MIN_BYTES } from "@/lib/seo/agent-settings";
import { contentSignalFor, contentSignalValue } from "@/lib/seo/content-signals";
import { robotsPlan } from "@/lib/seo/robots";
import { effectiveRobots } from "@/lib/seo/robots-settings";
import { settingsHref } from "@/lib/settings-areas";
import { AiContentSettings } from "./AiContentSettings";

/**
 * Settings → Search & SEO → Content for AI agents (D-125): Markdown versions of articles, /llms-full.txt and
 * Content-Signal lines in robots.txt, one switch each, all off by default. Saved by ai-content-actions.ts.
 */
export default async function AiContentSection() {
  const stored = await agentContentSettings();
  const { policy, extraRules } = await effectiveRobots();
  const signal = `Content-Signal: ${contentSignalValue(contentSignalFor(policy, robotsPlan({ policy, extraRules }).star.rules))}`;
  const newest = (await getPublishedContent({ preview: false })).find((a) => agentAccess(a) !== null);
  return (
    <section aria-labelledby="ai-content-title" className="space-y-4">
      <SectionHeading
        id="ai-content-title"
        title="Content for AI agents"
        description="What AI assistants and agents can read besides the pages: a Markdown version of each article, the full text of all of them in /llms-full.txt, and Content-Signal lines that tell crawlers how they may use what they fetch. Each is off until you turn it on, and applies at once on every server."
        aside={
          <a href="/llms.txt" target="_blank" rel="noopener" className="link text-sm">
            Open /llms.txt ↗
          </a>
        }
      />
      <Card>
        <AiContentSettings initial={stored} origin={siteUrl()} signal={signal} example={newest ? absoluteUrl(markdownPath(newest.path)) : null} minBytes={LLMS_FULL_MIN_BYTES} />
      </Card>
      <SeeAlso href={settingsHref("robots")}>Robots.txt & AI crawlers: the policy the Content-Signal lines follow, and the robots.txt preview</SeeAlso>
    </section>
  );
}
