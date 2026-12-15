import Link from "@/components/admin/AdminLink";
import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { GuideBrowser } from "@/components/guide/GuideBrowser";
import { GuideLayout, GuideSidebar } from "@/components/guide/GuideSidebar";
import { manualKindAddress, MANUAL_FAQ_PATH, MANUAL_SETTINGS_PATH } from "@/lib/overview-addresses";
import { getSiteConfig } from "@/lib/site-config";
import { requireRole } from "@/lib/session";
import { GUIDE_ADMIN_BASE, guideFor } from "@/lib/user-guide";

export const metadata = { title: "User manual" };

/**
 * Admin → User manual, the manual's home: the contents tree, search and every guide by category, for admins, authors
 * and demo accounts. Its sub-pages in the menu (D-320) are FAQs (faq/page.tsx) and the Settings reference
 * (settings-reference/page.tsx, admins); the home's old `?kind=faq|settings` views redirect there. Each guide and
 * question has its own page under this one ([id]/page.tsx); print/page.tsx is the whole manual on one page.
 */
export default async function GuidePage({ searchParams }: { searchParams: Promise<{ q?: string; area?: string; kind?: string }> }) {
  const user = await requireRole("admin", "author");
  // A demo account reads as an admin here (lib/demo.ts), so it gets the whole guide, like the admin it mirrors.
  const isAdmin = user.role === "admin";
  const [sp, { config }] = await Promise.all([searchParams, getSiteConfig()]);
  // The old FAQ and Settings views of this page are its sub-pages since D-320 (the Settings reference is for admins: an
  // author's old settings view, which listed nothing, stays here).
  const moved = manualKindAddress(sp);
  if (moved && (isAdmin || sp.kind !== "settings")) redirect(moved);
  const entries = guideFor(isAdmin);
  return (
    <>
      <AdminHeader
        title="User manual"
        description={
          <>
            How Moks CMS works, page by page: guides with diagrams. Answers to common questions are under <Link href={MANUAL_FAQ_PATH} className="link">FAQs</Link>
            {isAdmin ? <>, and every setting with its default under <Link href={MANUAL_SETTINGS_PATH} className="link">Settings reference</Link></> : null}.{" "}
            {config.general.features.publicGuide ? "It is also public at /user-manual." : "Only signed-in staff can see it (an admin can publish it at /user-manual under Appearance & settings → General)."}
          </>
        }
        actions={<Link href={`${GUIDE_ADMIN_BASE}/print`} className="min-h-9 rounded-md border border-line-strong px-3 py-2 text-sm">Printable manual</Link>}
      />
      <GuideLayout sidebar={<GuideSidebar entries={entries} base={GUIDE_ADMIN_BASE} />}>
        <GuideBrowser entries={entries} settings={[]} initial={sp} base={GUIDE_ADMIN_BASE} linkToAdmin only="guide" />
      </GuideLayout>
    </>
  );
}
