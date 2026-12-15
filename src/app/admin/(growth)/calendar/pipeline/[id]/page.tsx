import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { QualityPanel } from "@/components/editorial/QualityPanel";
import { buttonClass } from "@/components/ui/form";
import { STATE_LABELS, type PipelineState } from "@/lib/editorial/pipeline";
import { getQualityReport } from "@/lib/editorial/quality/report";
import { QualityError } from "@/lib/editorial/quality/service";
import { UUID } from "@/lib/seo-intel/http";

export const metadata = { title: "Quality review" };
export const dynamic = "force-dynamic";

/** Editorial → Pipeline → one item (D-180): its quality report, the visual audit, and Approve / Check again. */
export default async function QualityReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const report = await getQualityReport(id).catch((e) => {
    if (e instanceof QualityError && e.status === 404) return null;
    throw e;
  });
  if (!report) notFound();
  const state = STATE_LABELS[report.item.pipelineState as PipelineState] ?? report.item.pipelineState;
  return (
    <>
      <AdminHeader
        title={report.item.postTitle ?? report.item.title}
        description={`Quality review · ${state}`}
        breadcrumbs={[
          { href: "/admin/calendar", label: "Editorial calendar" },
          { href: `/admin/calendar?open=c:${id}#row-c-${id}`, label: "Calendar item" },
        ]}
        actions={
          report.item.postId ? (
            <Link className={buttonClass("secondary")} href={`/admin/posts/${report.item.postId}`}>
              Preview / edit
            </Link>
          ) : undefined
        }
      />
      <QualityPanel report={report} />
    </>
  );
}
