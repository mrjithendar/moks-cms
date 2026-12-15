import { AdminHeader } from "@/components/admin/ui";
import { GuideBrowser } from "@/components/guide/GuideBrowser";
import { GuideLayout, GuideSidebar } from "@/components/guide/GuideSidebar";
import { requireRole } from "@/lib/session";
import { GUIDE_ADMIN_BASE, guideFor } from "@/lib/user-guide";

export const metadata = { title: "FAQs · User manual" };

/**
 * Overview → User manual → FAQs (D-320): the manual's frequently asked questions, with search (?q=) and the category
 * chips (?area=), for admins, authors and demo accounts. Authors get the questions about pages they can open. It was
 * the manual home's FAQ view (`/admin/user-manual?kind=faq`, which redirects here). Each question also has its own
 * page ([id]/page.tsx next to this folder).
 */
export default async function GuideFaqPage({ searchParams }: { searchParams: Promise<{ q?: string; area?: string }> }) {
  const user = await requireRole("admin", "author");
  // A demo account reads as an admin here (lib/demo.ts), as on the manual's home page.
  const entries = guideFor(user.role === "admin");
  const sp = await searchParams;
  return (
    <>
      <AdminHeader title="FAQs" description="Short answers to common questions about Moks CMS. Search them, or narrow them to a category." breadcrumbs={[{ href: GUIDE_ADMIN_BASE, label: "User manual" }]} />
      <GuideLayout sidebar={<GuideSidebar entries={entries} base={GUIDE_ADMIN_BASE} onHome={false} />}>
        <GuideBrowser entries={entries} settings={[]} initial={sp} base={GUIDE_ADMIN_BASE} linkToAdmin only="faq" />
      </GuideLayout>
    </>
  );
}
