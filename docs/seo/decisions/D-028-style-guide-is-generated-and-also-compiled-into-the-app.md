## D-28 Style guide is generated, and also compiled into the app
`scripts/seo-style-guide.ts` measures the articles and writes `docs/seo/STYLE_GUIDE.md` plus
`src/lib/seo-intel/style-guide.ts` (same text), because `docs/` is not in the runtime image. It is the second cached
system block (after the rules), so it is billed at cache-read rates after the first call in a 5-minute window.
