import { count, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";
import { AdminSidebar } from "@/components/admin/AdminNav";
import { AdminScrollTop } from "@/components/admin/AdminScrollTop";
import { SessionGuard } from "@/components/SessionGuard";
import { Alert } from "@/components/ui/form";
import { getDb, schema } from "@/db";
import { reviewCount } from "@/lib/admin-bar-server";
import { NAV_PREFS_COOKIE, readNavPrefs, type NavItem } from "@/lib/admin-menu";
import { moderationCounts } from "@/lib/comments";
import { menuForModules, moduleStates } from "@/lib/modules";
import { settingsMenuItems } from "@/lib/settings-areas";
import { requireRole } from "@/lib/session";
import { SignOutButton } from "../account/SignOutButton";
// The admin stylesheet (search, analytics and calendar components are part of the CMS, so it loads on every admin page).
import "./(growth)/seo.css";

export const metadata: Metadata = { title: { default: "Admin", template: "%s · Admin" }, robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await requireRole("admin", "author");
  const db = await getDb();
  const isAdmin = user.role === "admin";
  const [comments, [unread], review, jar, modules] = await Promise.all([
    moderationCounts(),
    db.select({ n: count() }).from(schema.contactMessage).where(eq(schema.contactMessage.status, "new")),
    isAdmin ? reviewCount(db) : 0,
    cookies(),
    // Which optional modules are set up (lib/modules.ts): AI & SEO is drawn only while the SEO agent is.
    isAdmin ? moduleStates().catch(() => []) : [],
  ]);
  // One CMS (D-86): search, analytics, the editorial calendar and AI drafting are ordinary admin pages.
  // This list says which pages this person may open and what their badges count. Where each page sits in the menu
  // (Editorial calendar or Admin settings, its group, order and short name) is in lib/admin-menu.ts; `section` is only
  // the group of a page that file does not know yet.
  const items: NavItem[] = [
    { href: "/admin/user-manual", label: "User manual", section: "Overview" },
    // Editorial calendar (D-164): planning, writing and measuring content. The calendar's views, review and promotion,
    // and every content setting (Content settings; Content sources, Content topics and Profiles & playground are its
    // tabs, lib/admin-menu.ts MENU_HOMES).
    ...(isAdmin
      ? [
          { href: "/admin/calendar", label: "Editorial calendar", section: "Editorial calendar" },
          { href: "/admin/calendar/connect", label: "Connected calendar", section: "Editorial calendar" },
          { href: "/admin/calendar/pipeline", label: "Calendar pipeline", section: "Editorial calendar" },
          { href: "/admin/calendar/topics", label: "Calendar topics", section: "Editorial calendar" },
          { href: "/admin/calendar/results", label: "Calendar results", section: "Editorial calendar" },
          { href: "/admin/review", label: "Review queue", badge: review, section: "Editorial calendar" },
          { href: "/admin/promotion", label: "Promotion", section: "Editorial calendar" },
          { href: "/admin/calendar/settings", label: "Content settings", section: "Editorial calendar" },
        ]
      : []),
    { href: "/admin/posts", label: "Posts", section: "Content" },
    { href: "/admin/posts/new", label: "New post", section: "Content" },
    { href: "/admin/pages", label: "Pages", section: "Content" },
    { href: "/admin/pages/new", label: "New page", section: "Content" },
    { href: "/admin/media", label: "Media", section: "Content" },
    { href: "/admin/media/generate", label: "Generate media", section: "Content" },
    { href: "/admin/categories", label: "Categories", section: "Content" },
    { href: "/admin/tags", label: "Tags", section: "Content" },
    // Keywords and the SEO tools: what content to write or improve, from search and audience data.
    ...(isAdmin
      ? [
          { href: "/admin/keywords", label: "Keywords", section: "SEO" },
          { href: "/admin/keywords?view=striking", label: "Striking distance keywords", section: "SEO" },
          { href: "/admin/keywords?view=gaps", label: "Content gaps", section: "SEO" },
          { href: "/admin/keywords?view=cannibalization", label: "Keyword cannibalization", section: "SEO" },
          { href: "/admin/keywords/tracked", label: "Tracked keywords", section: "SEO" },
          { href: "/admin/recommendations", label: "Recommendations", section: "SEO" },
          { href: "/admin/content-audit", label: "Content audit", section: "SEO" },
          { href: "/admin/links", label: "Internal linking", section: "SEO" },
          { href: "/admin/content/analytics", label: "Content analytics", section: "SEO" },
          { href: "/admin/search", label: "Search performance", section: "SEO" },
          { href: "/admin/analytics", label: "Visitor analytics", section: "SEO" },
          { href: "/admin/page-insights", label: "Page insights", section: "SEO" },
          { href: "/admin/reports", label: "SEO-AI reports", section: "SEO" },
          { href: "/admin/technical", label: "Technical health", section: "SEO" },
          { href: "/admin/backlinks", label: "Backlinks", section: "SEO" },
          { href: "/admin/ai-visibility", label: "AI visibility", section: "SEO" },
          { href: "/admin/redirects", label: "Redirects", section: "SEO" },
        ]
      : []),
    // Community: people who write to you or book a call.
    { href: "/admin/comments", label: "Comments", badge: comments.pending + comments.reported, section: "Community" },
    ...(isAdmin
      ? [
          { href: "/admin/messages", label: "Messages", badge: unread?.n, section: "Community" },
          { href: "/admin/bookings", label: "Bookings", section: "Community" },
          // The /hire-me page is built in (not under Pages); its settings are a section of Appearance.
          { href: "/admin/appearance?section=hireMe", label: "Hire me page", section: "Community" },
        ]
      : []),
    // Admin settings (D-164): how the site and the admin are run. No content creation, editing or SEO tools here.
    { href: "/admin", label: "Dashboard", section: "Overview" },
    { href: "/admin/practice", label: "Python practice", section: "Practice" },
    ...(isAdmin
      ? [
          { href: "/admin/payments", label: "Payments", section: "Billing" },
          { href: "/admin/invoices", label: "Invoices", section: "Billing" },
          { href: "/admin/appearance", label: "Appearance", section: "Site settings" },
          // Sections of Appearance that people look for by name.
          { href: "/admin/appearance?section=navigation", label: "Menus", section: "Site settings" },
          { href: "/admin/appearance?section=homepage", label: "Homepage", section: "Site settings" },
          { href: "/admin/appearance?section=theme", label: "Typography & colours", section: "Site settings" },
          { href: "/admin/crewai", label: "CrewAI console", section: "AI & automation" },
          { href: "/admin/crewai/workflows", label: "Workflows", section: "AI & automation" },
          { href: "/admin/crewai/flows", label: "Flows", section: "AI & automation" },
          { href: "/admin/crewai/runs", label: "Flow runs", section: "AI & automation" },
          { href: "/admin/crewai/agents", label: "Agents", section: "AI & automation" },
          { href: "/admin/crewai/crews", label: "Crews", section: "AI & automation" },
          { href: "/admin/crewai/reports", label: "CrewAI reports", section: "AI & automation" },
          { href: "/admin/crewai/categories", label: "Crew and flow categories", section: "AI & automation" },
          { href: "/admin/crewai/config", label: "CrewAI import / export", section: "AI & automation" },
          { href: "/admin/automation/skills", label: "Skills", section: "AI & automation" },
          { href: "/admin/models", label: "ML models", section: "AI & automation" },
          { href: "/admin/article-index", label: "Article index", section: "AI & automation" },
          { href: "/admin/users", label: "Users", section: "Site settings" },
          { href: "/admin/privacy", label: "Privacy requests", section: "Site settings" },
          { href: "/admin/system", label: "System status", section: "Operations" },
          { href: "/admin/cache", label: "Cache", section: "Operations" },
          { href: "/admin/sync", label: "Data sync", section: "Operations" },
          { href: "/admin/backups", label: "Backups", section: "Operations" },
          { href: "/admin/export", label: "Export & import", section: "Operations" },
          { href: "/admin/database", label: "Database", section: "Operations" },
          { href: "/admin/audit", label: "Audit log", section: "Operations" },
          // The site's settings (lib/settings-areas.ts): the categories of Admin settings (D-169), except the content
          // settings, which are the calendar's (above). The SEO agent's categories only while the agent is set up.
          ...settingsMenuItems({ seoAgent: modules.some((m) => m.id === "seo-agent" && m.installed) }),
        ]
      : []),
    { href: "/admin/profile", label: "Author profile", section: "Account" },
    { href: "/admin/api-keys", label: "API keys", section: "Account" },
  ];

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
      <AdminSidebar items={menuForModules(items, modules)} role={user.demo ? "demo" : user.role} account={account} prefs={readNavPrefs(jar.get(NAV_PREFS_COOKIE)?.value)} />
      <div className="min-w-0 px-4 py-6 sm:px-6 sm:py-8 lg:px-10 lg:py-10">
        <div className="mx-auto max-w-6xl">
          {user.demo && (
            <div data-demo-banner className="mb-6">
              <Alert tone="info">
                <strong>Read-only demo.</strong> You see the admin exactly as the site owner does, but nothing you change is saved and nothing is sent.{" "}
                New here? Start with the <Link href="/admin/user-manual" className="link">User manual</Link>.
              </Alert>
            </div>
          )}
          {children}
        </div>
      </div>
      <AdminScrollTop />
      <SessionGuard userId={user.id} />
    </div>
  );
}
