## Title and meta description templates per type of page (2026-12-03, owner plan P6, D-126)

- **What changed.** Appearance → SEO & integrations has a new panel, **Title and description templates**: a title
  template and a meta description template for Articles, News, Projects, Pages, Topic pages, Tag pages, Author pages
  and the Search page, each with a live `SearchPreview` of one of the site's own pages (listings also show page 2).
  Variables `{title}`, `{site}`, `{sep}`, `{category}`, `{author}`, `{page}`, `{year}` and, in descriptions,
  `{description}`; unknown or unavailable variables block Publish. Empty parts collapse with their separator; a
  template gives the whole title (`title.absolute`), so the site name is never added twice. A post's or page's own SEO
  title and meta description always win. Empty templates (the default) leave every title and description as before.
  The search page now has `generateMetadata` (it read static metadata).
- **Files.** `src/lib/seo/title-templates.ts` (new: render, validate, precedence), `src/lib/seo/metadata.ts`
  (`pageMeta`), `src/lib/site-config/schema.ts` (`seo.templates`), `src/lib/pages/article.tsx`,
  `src/lib/pages/listing.tsx`, `src/lib/pages/listings.ts` (listing template types, `SEARCH_PAGE`),
  `src/app/[page]/page.tsx`, `src/app/search/page.tsx`, `src/app/admin/appearance/{panels.tsx,page.tsx,AppearanceEditor.tsx}`
  (panel, previews from real content), `src/components/admin/editor/EditorChrome.tsx` (`SearchPreview` `absolute`),
  `src/lib/user-guide.ts` (FAQ `faq-title-templates`), `src/lib/user-guide-settings.ts`; `tests/title-templates.test.tsx`
  (new). Docs: `docs/seo/DECISIONS.md` (D-126), `docs/APPEARANCE.md`, `docs/settings/admin-ui.md`,
  `docs/seo/DISCOVERY.md`.
- **Commands.** `vitest run --maxWorkers=2` after rebasing on master: 167 files passed, 1 skipped; 1,858 tests passed,
  1 skipped. `npm run lint`: 0 errors, 6 warnings (pre-existing, `src/lib/reports/`). `npm run typecheck`: passes.
- **Not covered.** The Articles, News and Projects listings keep their built-in search titles; the post and page
  editors' search previews do not apply templates yet. No migration (the site configuration is one JSON document).
