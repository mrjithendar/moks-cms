## Overview sub-items: Search & traffic, FAQs and Settings reference (D-320, owner's request, 2026-12-15)

- **What.** Overview's entries have sub-items, like the Calendar's (D-315): Dashboard → Search & traffic
  (`/admin/traffic`, admins), User manual (now the guides) → FAQs (`/admin/user-manual/faq`) and Settings reference
  (`/admin/user-manual/settings-reference`, admins). The Dashboard no longer ends with the Search Console / GA4 block;
  it is the new page, with the same parts and view controls. Each manual page searches its own kind, without the
  Guides / FAQ / Settings chips. Old addresses (`/admin?range=…`, `/admin/seo`, `/admin/user-manual?kind=faq|settings`)
  redirect with their query.
- **Files.** `src/lib/admin-menu.ts`, `src/app/admin/layout.tsx`, `src/app/admin/page.tsx`,
  `src/app/admin/traffic/page.tsx` (new), `src/app/admin/user-manual/page.tsx`, `src/app/admin/user-manual/faq/page.tsx`
  (new), `src/app/admin/user-manual/settings-reference/page.tsx` (new), `src/lib/overview-addresses.ts` (new),
  `src/lib/seo-intel/old-urls.ts`, `src/components/guide/GuideBrowser.tsx` (`only`), `src/components/guide/GuideSidebar.tsx`
  (`onHome`), `src/components/seo/merged/SeoOverview.tsx` (heading moved to the page), comments in `SeoShell.tsx` and
  `shell-data.ts`, `src/lib/user-guide.ts` (new guide "Search & traffic", manual and tour text, reserved ids), docs
  (`ADMIN_MENU.md`, `USER_GUIDE.md`, `seo/MANUAL_SETUP.md`, D-320), tests (`admin-submenus-overview.test.tsx` new,
  `admin-nav.test.tsx`, `user-guide.test.ts`, `seo-old-urls.test.ts`).
- **Checks.** ESLint on the changed files: clean. `npm run typecheck`: clean. Full `npx vitest run` (Node 22, four
  worktrees testing at once): 2986 passed, 7 failed, all seven 30 s timeouts in MDX-rendering tests this change does not
  touch (article route, custom crews, editor workflow, research checks, news desk, responsive content, SEO agent); those
  seven files pass when run again on their own. `next build` not run (left to CI).
- **Open.** A question's own page (`/admin/user-manual/<faq id>`) marks User manual in the menu, not FAQs: the menu
  matches addresses, and questions and guides share one address pattern.
- **Manual steps.** None.
