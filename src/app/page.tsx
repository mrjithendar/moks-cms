import type { Metadata } from "next";
import { AskBlog } from "@/components/ask/AskBlog";
import { FollowBox } from "@/components/follow/FollowBox";
import { Container } from "@/components/Container";
import { JsonLd } from "@/components/JsonLd";
import { HomeSections } from "@/components/sections/HomeSections";
import { site, siteUrl } from "@/config/site";
import { getSiteConfig } from "@/lib/site-config";
import { organizationLd, websiteLd } from "@/lib/seo/jsonld";

// ISR (lib/page-cache.ts): rendered once, served from the page cache, re-rendered after 300 s (PAGE_REVALIDATE_SECONDS)
// and cleared on every replica when content or settings change.
export const revalidate = 300;

export async function generateMetadata(): Promise<Metadata> {
  const { config } = await getSiteConfig();
  const g = config.general;
  return {
    title: { absolute: config.seo.homeTitle },
    description: g.description,
    alternates: { canonical: siteUrl() },
    openGraph: { type: "website", url: siteUrl(), siteName: g.siteName, locale: site.locale, title: g.siteName, description: g.description },
  };
}

/** The homepage: sections configured in Admin → Appearance → Homepage. */
export default async function HomePage() {
  const { config } = await getSiteConfig();
  return (
    <>
      <JsonLd data={[websiteLd(), organizationLd()]} />
      <HomeSections config={config} />
      <Container>
        <AskBlog placement="home" />
        <FollowBox placement="home" />
      </Container>
    </>
  );
}
