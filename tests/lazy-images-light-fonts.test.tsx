import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Logo } from "@/components/Logo";
import { BannerBackground } from "@/components/site/BannerBackground";
import { markdownToHtml } from "@/lib/mdx/html";
import { themeCss } from "@/lib/site-config/css";
import { BODY_FONTS, CODE_FONTS, defaultConfig, validateConfig, type Banner, type ImageRef, type SiteConfig } from "@/lib/site-config/schema";

vi.mock("server-only", () => ({}));

const img = (src: string, extra: Partial<ImageRef> = {}): ImageRef => ({
  src,
  width: 1600,
  height: 900,
  alt: "Team at work",
  decorative: false,
  focalX: 50,
  focalY: 50,
  fit: "cover",
  ...extra,
});
const DESKTOP = "/media/0f8fad5b-d9cb-469f-a165-70867728950e/hero.jpg";
const MOBILE = "/media/7c9e6679-7425-40de-944b-e07fc1f90ae7/hero-mobile.jpg";
const VIDEO = "/media/0f8fad5b-d9cb-469f-a165-70867728950e/demo.mp4";
const POSTER = "/media/0f8fad5b-d9cb-469f-a165-70867728950e/demo.jpg";

function withFonts(body: SiteConfig["theme"]["fonts"]["body"], code: SiteConfig["theme"]["fonts"]["code"]): SiteConfig {
  const c = defaultConfig();
  c.theme.fonts = { body, heading: body, code };
  return c;
}

describe("lightweight fonts", () => {
  it("offers the system fonts, which download nothing", () => {
    expect(BODY_FONTS.system).toMatch(/no download/);
    expect(CODE_FONTS["system-mono"]).toMatch(/no download/);
    expect(validateConfig(withFonts("system", "system-mono")).ok).toBe(true);
  });

  it("points the system choices at the reader's own fonts, with no self-hosted face", () => {
    const css = themeCss(withFonts("system", "system-mono"));
    const root = /:root\{([^}]*)\}/.exec(css)![1]!;
    const sans = /--font-sans:([^;]*)/.exec(root)![1]!;
    const heading = /--font-heading:([^;]*)/.exec(root)![1]!;
    const mono = /--font-mono:([^;]*)/.exec(root)![1]!;
    for (const stack of [sans, heading, mono]) expect(stack).not.toContain("var(");
    expect(sans.startsWith("ui-sans-serif, system-ui")).toBe(true);
    expect(mono.startsWith("ui-monospace")).toBe(true);
  });

  it("keeps the self-hosted faces for the other choices", () => {
    const css = themeCss(withFonts("inter", "jetbrains-mono"));
    expect(css).toContain("--font-sans:var(--font-inter), ui-sans-serif");
    expect(css).toContain("--font-mono:var(--font-jetbrains), ui-monospace");
    expect(themeCss(withFonts("source-serif", "ibm-plex-mono"))).toContain("--font-sans:var(--font-source-serif), ui-serif");
  });

  it("preloads no font, so a theme that does not use Inter never downloads it", () => {
    const layout = readFileSync(path.join(process.cwd(), "src/app/layout.tsx"), "utf8");
    const declared = layout.match(/^const \w+ = (Inter|JetBrains_Mono|IBM_Plex_Sans|Source_Sans_3|Source_Serif_4|IBM_Plex_Mono)\(\{[^\n]*$/gm) ?? [];
    expect(declared).toHaveLength(6);
    for (const line of declared) expect(line).toContain("preload: false");
  });
});

describe("lazy images", () => {
  it("renders a banner with a mobile crop as one <picture>, so only one image downloads", () => {
    const banner: Banner = { desktop: img(DESKTOP), mobile: img(MOBILE, { focalX: 20, fit: "contain" }), overlayColor: "#0b1220", overlayOpacity: 60, height: "md" };
    const html = renderToStaticMarkup(<BannerBackground banner={banner} priority />);
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain("<picture>");
    expect(html).toMatch(/<source media="\(max-width: 639\.98px\)" srcSet="[^"]*hero-mobile\.jpg/);
    expect(html).toMatch(/<img [^>]*loading="eager"/);
    expect(html).toMatch(/<img [^>]*fetchPriority="high"/);
    expect(html).toContain('data-mobile-fit="contain"');
    expect(html).toContain("--mobile-position:20% 50%");
  });

  it("keeps a banner without a mobile crop as a single image, lazy unless it is the priority one", () => {
    const banner: Banner = { desktop: img(DESKTOP), mobile: null, overlayColor: "#0b1220", overlayOpacity: 60, height: "md" };
    expect(renderToStaticMarkup(<BannerBackground banner={banner} />)).toMatch(/<img [^>]*loading="lazy"/);
    expect(renderToStaticMarkup(<BannerBackground banner={banner} priority />)).toMatch(/<img [^>]*loading="eager"/);
  });

  it("loads only the logo variant that is shown", () => {
    const branding = { ...defaultConfig().branding, logoLight: img(DESKTOP, { width: 300, height: 60 }) };
    const single = renderToStaticMarkup(<Logo branding={branding} siteName="Example.com" />);
    expect(single).not.toContain('loading="lazy"');
    const variants = renderToStaticMarkup(<Logo branding={{ ...branding, logoDark: img(MOBILE, { width: 300, height: 60 }) }} siteName="Example.com" />);
    expect(variants.match(/<img [^>]*loading="lazy"/g)).toHaveLength(2);
  });

  it("downloads nothing of a video with a poster until it is played", async () => {
    const withPoster = await markdownToHtml(`::video{src="${VIDEO}" poster="${POSTER}"}`);
    expect(withPoster).toMatch(/<video [^>]*preload="none"/);
    const without = await markdownToHtml(`::video{src="${VIDEO}"}`);
    expect(without).toMatch(/<video [^>]*preload="metadata"/);
  });
});
