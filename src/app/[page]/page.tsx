import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { absoluteUrl, site } from "@/config/site";
import { getPage } from "@/lib/content";
import { pageMeta, shareImages } from "@/lib/seo/metadata";
import { ContactForm } from "@/components/ContactForm";
import { PageView } from "@/lib/pages/page-view";
import { getSettings } from "@/lib/settings";
import { turnstileKeys } from "@/lib/turnstile";
import { findRedirect } from "@/lib/redirects";

type Props = { params: Promise<{ page: string }> };

// Only pages that exist in the database render; everything else at this level is a 404 (cached like a page).
// ISR (lib/page-cache.ts): rendered once, served from the page cache, re-rendered after 300 s (PAGE_REVALIDATE_SECONDS)
// and cleared on every replica when content or settings change.
export const revalidate = 300;
// No paths at build time (the build has no database): each one is rendered on its first request, then cached.
export async function generateStaticParams() {
  return [];
}

async function load(slug: string) {
  const page = await getPage(slug);
  if (!page) {
    const moved = await findRedirect(`/${slug}`);
    if (moved) permanentRedirect(moved);
    notFound();
  }
  return page;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { frontmatter: fm, path } = await load((await params).page);
  const title = fm.seoTitle ?? fm.title;
  // The page's own SEO fields win; else the Pages template (D-126); else the page's title and description.
  const meta = await pageMeta({ type: "pages", title: fm.title, description: fm.description, seoTitle: fm.seoTitle, seoDescription: fm.seoDescription });
  const description = meta.description;
  const images = shareImages(fm.featuredImage && { url: absoluteUrl(fm.featuredImage.src), width: fm.featuredImage.width, height: fm.featuredImage.height, alt: fm.featuredImage.alt });
  return {
    title: meta.title,
    description,
    alternates: { canonical: absoluteUrl(path) },
    openGraph: {
      type: "website",
      url: absoluteUrl(path),
      siteName: site.name,
      locale: site.locale,
      title,
      description,
      images: images.og,
    },
    twitter: { ...images.twitter, title, description },
    ...(fm.noindex ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function StaticPage({ params }: Props) {
  const page = await load((await params).page);
  const contactForm =
    page.slug === "contact" && (await getSettings()).features.contactForm ? (
      <ContactForm siteKey={(await turnstileKeys()).siteKey} />
    ) : undefined;
  return <PageView page={page} after={contactForm} />;
}
