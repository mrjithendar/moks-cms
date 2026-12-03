import type { Metadata } from "next";
import { absoluteUrl, site } from "@/config/site";
import { ogSize } from "@/lib/og/card";
import { getSiteConfig } from "@/lib/site-config";
import { defaultTitle, resolveDescription, resolveTitle, yearIn, type ResolvedTitle, type TemplateType } from "./title-templates";

export { TITLE_BUDGET } from "./title-templates";

const nextTitle = (r: ResolvedTitle): Metadata["title"] => (r.absolute ? { absolute: r.text } : r.text);

/**
 * The root layout's `%s | Site` template, unless the suffix would push the title past the budget: then the
 * bare title, so the words that describe the page are the ones shown rather than a truncated brand name.
 */
export async function seoTitle(title: string): Promise<Metadata["title"]> {
  const { config } = await getSiteConfig();
  return nextTitle(defaultTitle(title, { site: config.general.siteName, sep: config.seo.titleSeparator }));
}

export type PageMetaInput = {
  /** Which template applies (Admin → Appearance → SEO & integrations); none = the page's own title as always. */
  type?: TemplateType;
  /** The page's own title and description: {title} and {description}, and what is shown without a template. */
  title: string;
  description: string;
  /** The page's own SEO title and meta description: they always win over a template. */
  seoTitle?: string;
  seoDescription?: string;
  category?: string;
  author?: string;
  /** Listing page number (1 when absent). */
  page?: number;
};

/**
 * Title and meta description for a page, from its own SEO fields, the template for its type (D-126) or, with
 * neither, exactly as before templates: `title (page N)` + the root layout's `| Site`, and the page's description.
 */
export async function pageMeta(input: PageMetaInput): Promise<{ title: Metadata["title"]; description: string }> {
  const { config } = await getSiteConfig();
  const template = input.type ? config.seo.templates[input.type] : { title: "", description: "" };
  const values = {
    title: input.title,
    description: input.description,
    site: config.general.siteName,
    sep: config.seo.titleSeparator,
    year: yearIn(config.general.timezone),
    category: input.category,
    author: input.author,
    page: input.page,
  };
  return {
    title: nextTitle(resolveTitle(template.title, values, input.seoTitle)),
    description: resolveDescription(template.description, values, input.seoDescription),
  };
}

/**
 * The site-wide card (src/app/opengraph-image.tsx). A page that sets its own `openGraph` replaces the root
 * one, file-based image included, so pages without an image of their own pass this explicitly.
 */
export function defaultShareImage(): ShareImage {
  return { url: absoluteUrl("/opengraph-image"), ...ogSize, alt: site.name };
}

type ShareImage = { url: string; width?: number; height?: number; alt?: string };

/** Open Graph images plus the matching large Twitter/X card, falling back to the site-wide card. */
export function shareImages(image?: ShareImage): { og: ShareImage[]; twitter: NonNullable<Metadata["twitter"]> } {
  const img = image ?? defaultShareImage();
  return { og: [img], twitter: { card: "summary_large_image", images: [img.url] } };
}
