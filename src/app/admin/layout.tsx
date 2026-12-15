import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import { AdminMenuProvider } from "@/components/admin/AdminMenuContext";
import { AdminSidebar } from "@/components/admin/AdminNav";
import { AdminScrollTop } from "@/components/admin/AdminScrollTop";
import { TableLabels } from "@/components/admin/TableLabels";
import { SessionGuard } from "@/components/SessionGuard";
import { Alert } from "@/components/ui/form";
import { adminBadges } from "@/lib/admin-badges";
import { BOOKING_VIEWS, COMMENT_VIEWS, MEDIA_HISTORY_VIEWS, MESSAGE_VIEWS, mediaHistoryHref, PAGES_TRASH_HREF, POST_VIEWS, postsViewHref, profilesHref } from "@/lib/admin-views";
import { PROMOTION_VIEWS, promotionViewHref } from "@/lib/editorial/calendar-address-keys";
import { NAV_PREFS_COOKIE, readNavPrefs, SETTINGS_IN_MENU, type NavItem } from "@/lib/admin-menu";
import { menuForModules, moduleStates } from "@/lib/modules";
import { settingsCategoryHref, settingsMenuItems } from "@/lib/settings-areas";
import { requireRole } from "@/lib/session";
import { SignOutButton } from "../account/SignOutButton";
// The admin stylesheet (search, analytics and calendar components are part of the CMS, so it loads on every admin page).
import "./(growth)/seo.css";

export const metadata: Metadata = { title: { default: "Admin", template: "%s · Admin" }, robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await requireRole("admin", "author");
  const isAdmin = user.role === "admin";
  // The badges are counted at most every few seconds per process (lib/admin-badges.ts), not on every page and preload.
  const [badges, jar, modules] = await Promise.all([
    adminBadges(),
    cookies(),
    // Which optional modules are set up (lib/modules.ts): AI & SEO is drawn only while the SEO agent is.
    isAdmin ? moduleStates().catch(() => []) : [],
  ]);
  const comments = badges.comments;
  const unread = { n: badges.unreadMessages };
  const review = isAdmin ? badges.review : 0;
  const seoAgent = modules.some((m) => m.id === "seo-agent" && m.installed);
  // One CMS (D-86): search, analytics, the editorial calendar and AI drafting are ordinary admin pages.
  // This list says which pages this person may open and what their badges count. Where each page sits in the menu
  // (its group, order and short name) is in lib/admin-menu.ts (D-305: five groups of direct links); `section` is only
  // the group of a page that file does not know yet. Pages that are views of another page (the
  // keyword views, the sections of Appearance, the other settings categories) are chosen on that page, not here.
  const items: NavItem[] = [
    // Overview (D-320): Search & traffic (admins, as it was on the Dashboard) under the Dashboard; FAQs and the
    // Settings reference (admins, as before) under the User manual.
    { href: "/admin", label: "Dashboard", section: "Overview" },
    ...(isAdmin ? [{ href: "/admin/traffic", label: "Search & traffic", section: "Overview" }] : []),
    { href: "/admin/user-manual", label: "User manual", section: "Overview" },
    { href: "/admin/user-manual/faq", label: "FAQs", section: "Overview" },
    ...(isAdmin ? [{ href: "/admin/user-manual/settings-reference", label: "Settings reference", section: "Overview" }] : []),
    // Editorial: planning, writing and publishing content. The Calendar and its sub-pages (D-315); the review queue's
    // badge counts the drafts waiting in it.
    ...(isAdmin
      ? [
          { href: "/admin/calendar", label: "Editorial calendar", section: "Editorial" },
          { href: "/admin/calendar/planner", label: "Calendar plan", section: "Editorial" },
          { href: "/admin/calendar/discovery", label: "Topic discovery", section: "Editorial" },
          { href: "/admin/review", label: "Review", badge: review, section: "Editorial" },
          { href: "/admin/calendar/results", label: "Calendar results", section: "Editorial" },
          { href: "/admin/promotion", label: "Promotion", section: "Editorial" },
          // Promotion's views, which were its Show drop-down (D-322).
          ...PROMOTION_VIEWS.map(([view, label]) => ({ href: promotionViewHref(view), label: `Promotion: ${label}`, section: "Editorial" })),
        ]
      : []),
    // Posts and Media with their sub-pages (D-319): authors may open each of them too.
    // Views that were tabs on their pages are sub-entries since D-322 (lib/admin-views.ts).
    { href: "/admin/posts", label: "Posts", section: "Editorial" },
    ...POST_VIEWS.map(([status, label]) => ({ href: postsViewHref(status), label: `Posts: ${label}`, section: "Editorial" })),
    { href: "/admin/posts/seo", label: "Bulk SEO editing", section: "Editorial" },
    { href: "/admin/pages", label: "Pages", section: "Editorial" },
    { href: PAGES_TRASH_HREF, label: "Pages: Trash", section: "Editorial" },
    { href: "/admin/media", label: "Media", section: "Editorial" },
    { href: "/admin/media/alt-text", label: "Alt text suggestions", section: "Editorial" },
    { href: "/admin/media/generate", label: "Generate media", section: "Editorial" },
    { href: "/admin/media/generate/history", label: "Media history", section: "Editorial" },
    ...MEDIA_HISTORY_VIEWS.map(([kind, label]) => ({ href: mediaHistoryHref(kind), label: `Media history: ${label}`, section: "Editorial" })),
    { href: "/admin/categories", label: "Categories", section: "Editorial" },
    { href: "/admin/tags", label: "Tags", section: "Editorial" },
    { href: "/admin/comments", label: "Comments", badge: comments.pending + comments.reported, section: "Editorial" },
    ...COMMENT_VIEWS.map(([status, label]) => ({ href: `/admin/comments?status=${status}`, label: `Comments: ${label}`, section: "Editorial" })),
    ...(isAdmin
      ? [
          { href: "/admin/messages", label: "Messages", badge: unread?.n, section: "Editorial" },
          ...MESSAGE_VIEWS.map(([status, label]) => ({ href: `/admin/messages?status=${status}`, label: `Messages: ${label}`, section: "Editorial" })),
          { href: "/admin/bookings", label: "Bookings", section: "Editorial" },
          ...BOOKING_VIEWS.map(([status, label]) => ({ href: `/admin/bookings?status=${status}`, label: `Bookings: ${label}`, section: "Editorial" })),
          // Editorial settings and its sub-pages (D-319); the Library's record pages are the SEO agent's (their layout's
          // ModuleGate), so they are left out while it is not set up.
          { href: "/admin/calendar/settings", label: "Editorial settings", section: "Editorial" },
          { href: "/admin/calendar/settings/discovery", label: "Discovery settings", section: "Editorial" },
          { href: "/admin/calendar/settings/writing", label: "Writing settings", section: "Editorial" },
          { href: "/admin/calendar/settings/publishing", label: "Publishing settings", section: "Editorial" },
          ...(seoAgent
            ? [
                { href: "/admin/content/sources", label: "Content sources", section: "Editorial" },
                { href: "/admin/content/topics", label: "Topic categories", section: "Editorial" },
                { href: profilesHref("writing"), label: "Writing profiles", section: "Editorial" },
                { href: profilesHref("image"), label: "Image profiles", section: "Editorial" },
              ]
            : []),
        ]
      : []),
    // SEO intelligence and AI & automation: the SEO agent module's pages (lib/modules.ts hides them when it is not set up).
    ...(isAdmin
      ? [
          // SEO intelligence entries and their sub-pages (D-318).
          { href: "/admin/keywords", label: "Keywords", section: "SEO" },
          { href: "/admin/keywords/tracked", label: "Rank tracking", section: "SEO" },
          { href: "/admin/recommendations", label: "Content opportunities", section: "SEO" },
          { href: "/admin/recommendations/gaps", label: "Content gaps", section: "SEO" },
          { href: "/admin/backlinks", label: "Backlinks", section: "SEO" },
          { href: "/admin/technical", label: "Site audit", section: "SEO" },
          { href: "/admin/content-audit", label: "Content audit", section: "SEO" },
          { href: "/admin/page-insights", label: "Page insights", section: "SEO" },
          { href: "/admin/links", label: "Internal linking", section: "SEO" },
          { href: "/admin/links/broken", label: "Broken links", section: "SEO" },
          { href: "/admin/links/keywords", label: "Keyword links", section: "SEO" },
          { href: "/admin/links/suggestions", label: "Link suggestions", section: "SEO" },
          { href: "/admin/ai-visibility", label: "AI visibility", section: "SEO" },
          { href: "/admin/reports", label: "SEO-AI reports", section: "SEO" },
          { href: "/admin/search", label: "Search performance", section: "SEO" },
          { href: "/admin/analytics", label: "Visitor analytics", section: "SEO" },
          { href: "/admin/content/analytics", label: "Content analytics", section: "SEO" },
          { href: "/admin/redirects", label: "Redirects", section: "SEO" },
          { href: "/admin/redirects/site-folder", label: "Site folder rules", section: "SEO" },
          // AI & automation and the sub-pages drawn under its entries (D-317); AI settings (Admin settings → AI & SEO)
          // is listed with the settings below, its pages of their own and the AI records set once here.
          { href: "/admin/crewai", label: "CrewAI console", section: "AI & automation" },
          { href: "/admin/crewai/config", label: "CrewAI configuration", section: "AI & automation" },
          { href: "/admin/crewai/flows", label: "Flows", section: "AI & automation" },
          { href: "/admin/crewai/workflows", label: "Editorial workflows", section: "AI & automation" },
          { href: "/admin/crewai/schedules", label: "Flow schedules", section: "AI & automation" },
          { href: "/admin/crewai/crews", label: "Crews", section: "AI & automation" },
          { href: "/admin/crewai/categories", label: "Crew and flow categories", section: "AI & automation" },
          { href: "/admin/crewai/agents", label: "Agents", section: "AI & automation" },
          { href: "/admin/automation/skills", label: "Skills", section: "AI & automation" },
          { href: "/admin/automation/skills/custom", label: "Your skills", section: "AI & automation" },
          { href: "/admin/crewai/runs", label: "Flow runs", section: "AI & automation" },
          { href: "/admin/settings/ai-seo/seo-rules", label: "SEO rules settings", section: "AI & automation" },
          { href: "/admin/settings/ai-seo/search-engines", label: "Search engine settings", section: "AI & automation" },
          { href: "/admin/settings/ai-seo/ml-retrieval", label: "ML and retrieval settings", section: "AI & automation" },
          { href: "/admin/models", label: "ML models", section: "AI & automation" },
          { href: "/admin/article-index", label: "Article index", section: "AI & automation" },
        ]
      : []),
    // Administration: how the site and the admin are run.
    ...(isAdmin
      ? [
          { href: "/admin/appearance", label: "Appearance", section: "Administration" },
          { href: "/admin/users", label: "Users", section: "Administration" },
        ]
      : []),
    { href: "/admin/profile", label: "Author profile", section: "Administration" },
    { href: "/admin/api-keys", label: "API keys", section: "Administration" },
    ...(isAdmin
      ? [
          { href: "/admin/privacy", label: "Privacy requests", section: "Administration" },
          { href: "/admin/payments", label: "Payments", section: "Administration" },
          { href: "/admin/invoices", label: "Invoices", section: "Administration" },
          { href: "/admin/backups", label: "Backups", section: "Administration" },
          { href: "/admin/audit", label: "Audit log", section: "Administration" },
          { href: "/admin/system", label: "System status", section: "Administration" },
          { href: "/admin/cache", label: "Cache", section: "Administration" },
          { href: "/admin/sync", label: "Data sync", section: "Administration" },
          { href: "/admin/export", label: "Export & import", section: "Administration" },
          { href: "/admin/database", label: "Database", section: "Administration" },
          // The settings categories that are menu entries (lib/admin-menu.ts SETTINGS_IN_MENU); the others are one
          // choice away on the settings page. AI & SEO only while the SEO agent is set up.
          ...settingsMenuItems({ seoAgent }).filter((i) => SETTINGS_IN_MENU.some((id) => i.href === settingsCategoryHref(id))),
        ]
      : []),
    { href: "/admin/practice", label: "Python practice", section: "Administration" },
    { href: "/admin/practice/problems", label: "Practice problems", section: "Administration" },
    { href: "/admin/practice/catalog", label: "Practice roles & topics", section: "Administration" },
  ];

  const menuItems = menuForModules(items, modules);

  const account = (
    <>
      <p className="truncate font-medium text-fg" title={user.name}>{user.name}</p>
      <p className="truncate text-fg-subtle" title={user.email}>{user.email}</p>
      <SignOutButton className="mt-3" />
    </>
  );

  return (
    <div data-admin-shell className="min-h-[calc(100dvh-var(--spacing-chrome))] bg-surface-muted md:grid md:grid-cols-[auto_minmax(0,1fr)]">
      {/* The sidebar is the first column and as wide as it draws itself: full, or icons only (components/admin/AdminNav.tsx). */}
      <TableLabels />
      <AdminSidebar items={menuItems} role={user.demo ? "demo" : user.role} account={account} prefs={readNavPrefs(jar.get(NAV_PREFS_COOKIE)?.value)} />
      <div className="min-w-0 px-4 py-6 sm:px-6 sm:py-8 lg:px-10 lg:py-10">
        <div className="mx-auto max-w-screen-2xl">
          {user.demo && (
            <div data-demo-banner className="mb-6">
              <Alert tone="info">
                <strong>Read-only demo.</strong> You see the admin exactly as the site owner does, but nothing you change is saved and nothing is sent.{" "}
                New here? Start with the <Link href="/admin/user-manual" className="link">User manual</Link>.
              </Alert>
            </div>
          )}
          {/* The same pages for the ⌘K palette inside a page (lib/admin-palette.ts). */}
          <AdminMenuProvider items={menuItems} seoAgent={seoAgent}>{children}</AdminMenuProvider>
        </div>
      </div>
      <AdminScrollTop />
      <SessionGuard userId={user.id} />
    </div>
  );
}
