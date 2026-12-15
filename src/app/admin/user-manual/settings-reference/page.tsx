import { AdminHeader } from "@/components/admin/ui";
import { GuideBrowser } from "@/components/guide/GuideBrowser";
import { GuideLayout, GuideSidebar } from "@/components/guide/GuideSidebar";
import { requireRole } from "@/lib/session";
import { GUIDE_ADMIN_BASE, guideFor } from "@/lib/user-guide";
import { settingsReference } from "@/lib/user-guide-settings";

export const metadata = { title: "Settings reference · User manual" };

/**
 * Overview → User manual → Settings reference (D-320): every setting and option with what it does and its default,
 * with search (?q=) and the category chips (?area=). Admins and demo accounts only, as it was on the manual's home
 * (`/admin/user-manual?kind=settings`, which redirects here). Defaults only: never the values saved on this site.
 */
export default async function GuideSettingsReferencePage({ searchParams }: { searchParams: Promise<{ q?: string; area?: string }> }) {
  // A demo account reads as an admin (lib/demo.ts), so it gets the reference, like the admin it mirrors.
  await requireRole("admin");
  const sp = await searchParams;
  return (
    <>
      <AdminHeader title="Settings reference" description="Every setting and option of the CMS, what it does and its default, each under the page that holds it." breadcrumbs={[{ href: GUIDE_ADMIN_BASE, label: "User manual" }]} />
      <GuideLayout sidebar={<GuideSidebar entries={guideFor(true)} base={GUIDE_ADMIN_BASE} onHome={false} />}>
        <GuideBrowser entries={[]} settings={settingsReference()} initial={sp} base={GUIDE_ADMIN_BASE} linkToAdmin only="settings" />
      </GuideLayout>
    </>
  );
}
