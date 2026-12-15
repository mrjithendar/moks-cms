import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/ui";
import { SeoOverview } from "@/components/seo/merged/SeoOverview";
import { shellData } from "@/components/seo/merged/shell-data";
import { SeoViewControls } from "@/components/seo/SeoShell";
import { requireRole } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Search & traffic" };

/**
 * Overview → Dashboard → Search & traffic (D-320): Search Console and GA4 at a glance, the part that used to close the
 * Dashboard, now a page of its own with the same parts: the period / compare / property / sync bar (?range, ?start,
 * ?end, ?compare), the source banners, the setup checklist, health score, review queue and top movers, Key metrics and
 * Trends. Admins only, as it was on the Dashboard; the old `/admin?range=…` address redirects here.
 */
export default async function TrafficPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireRole("admin");
  const [sp, shell] = await Promise.all([searchParams, shellData()]);
  return (
    <>
      <AdminHeader
        title="Search & traffic"
        description="Search Console and GA4 for jithendar.com, AI drafts waiting for you, and what needs attention."
        breadcrumbs={[{ href: "/admin", label: "Dashboard" }]}
      />
      <section aria-label="Search and traffic">
        <SeoOverview
          sp={sp}
          controls={
            <Suspense>
              <SeoViewControls property={shell.property} sync={shell.sync} />
            </Suspense>
          }
        />
      </section>
    </>
  );
}
