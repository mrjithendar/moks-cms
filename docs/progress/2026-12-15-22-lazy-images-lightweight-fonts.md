## Lazy images and lightweight fonts (perf, 2026-12-15)

**Before:** public images were already lazy (Markdown images, card covers, iframes), with the lead cover eager. Four
places still downloaded more than readers see: a banner with a mobile crop rendered two eager `<Image>`s and hid one
with CSS (a hidden eager image still downloads, so phones fetched the desktop hero too); a logo with a dark or mobile
variant downloaded every variant; a video with a poster preloaded its metadata; about ten admin previews and lists
(news review, media jobs, draft diagrams, editor images, appearance previews) had no `loading="lazy"`. Fonts were
self-hosted with next/font, but Inter (47 KB) was preloaded on every page whatever font the theme used, and there was
no choice that downloads nothing.

**After:**
- Banner with a mobile crop: one `<picture>` (`getImageProps`, `<source media="(max-width: 639.98px)">`), so only
  the image for the current width downloads; the mobile crop keeps its own fit and focal point (globals.css
  `.banner-art`). A banner without a mobile crop is unchanged.
- Logo with variants: all variants are lazy, so only the one shown downloads. A single logo stays eager.
- `::video` with a poster: `preload="none"` (MDX component and the HTML path); without a poster: `metadata` as before.
- Admin images listed above: `loading="lazy" decoding="async"`.
- Fonts: Admin → Appearance → Typography offers "System font (no download)" for body and headings and "System
  monospace (no download)" for code. No next/font face is preloaded any more, so a theme that does not use Inter
  never downloads it; a theme that does gets it from the CSS, shown first in next/font's size-adjusted fallback.

**Measured** (local production build with the jithendar.com content, `CONTENT_PREVIEW=true`; HTML, CSS and JS gzip -9,
fonts and images as served; first visit, empty cache):

| Page | Before (Inter + JetBrains Mono) | After, same fonts | After, System font + System monospace |
|---|---|---|---|
| Home (mobile) | 405 KB | 405 KB (Inter no longer preloaded) | 358 KB |
| /blog | 316 KB | 316 KB | 269 KB |
| Article with code (aws-vpc-explained-guided-tour) | 397 KB | 397 KB | 310 KB |

Images on these pages did not change in bytes: they were already lazy, and the lead cover on the home page stays
eager with high priority (it is the largest element in view). The banner, logo and video changes save bytes only on
sites that use a mobile banner crop, logo variants or posters.

**Files:** `src/app/layout.tsx`, `src/lib/site-config/{schema,css}.ts`, `src/app/admin/appearance/panels.tsx`,
`src/components/site/BannerBackground.tsx`, `src/app/globals.css`, `src/components/Logo.tsx`,
`src/components/ContentMedia.tsx`, `src/lib/mdx/shortcodes.ts`, admin image components, `src/lib/user-guide-settings.ts`,
docs (APPEARANCE, DESIGN_SYSTEM, MEDIA), `tests/lazy-images-light-fonts.test.tsx`.

**Commands:** `npm run lint` (0 errors, 8 existing warnings), `npm run typecheck` (pass), `npm test` (255 files,
3045 passed, 1 skipped), `npm run build` (pass).

**Manual step:** to use the lightest fonts on jithendar.com, choose System font (body and heading) and System monospace
in Admin → Appearance → Typography. Nothing changes until then.
