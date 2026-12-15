import Link from "@/components/admin/AdminLink";
import { Flash, type FlashParams } from "@/components/admin/Flash";
import { AdminHeader } from "@/components/admin/ui";
import { PagePicker } from "@/components/admin/PagePicker";
import { MEDIA_PICKER } from "@/lib/admin-views";
import { altQueue, altRunStatus, QUEUE_PAGE_SIZE, type AltSuggestion } from "@/lib/media-gen/alt-text";
import { requireRole } from "@/lib/session";
import { settingsHref } from "@/lib/settings-areas";
import { AltTextBulk } from "../AltTextBulk";
import { AltTextQueue } from "./AltTextQueue";

export const metadata = { title: "Alt text suggestions" };

const TABS: { status: AltSuggestion["status"]; label: string }[] = [
  { status: "pending", label: "Waiting for review" },
  { status: "accepted", label: "Accepted" },
  { status: "rejected", label: "Rejected" },
];

/**
 * Media → Alt text suggestions (D-132): the review queue. A vision model's suggestions (the bulk run's, and those asked
 * for one image at a time) wait here; Accept writes the alt text to the image, Reject leaves it as it is.
 */
export default async function AltTextPage({ searchParams }: { searchParams: FlashParams }) {
  const viewer = await requireRole("admin", "author");
  const sp = await searchParams;
  const status = TABS.find((t) => t.status === sp.status)?.status ?? "pending";
  const page = Math.max(1, Math.floor(Number(sp.page) || 1));
  const [queue, run] = await Promise.all([altQueue({ status, page }), altRunStatus()]);
  const pages = Math.max(1, Math.ceil(queue.total / QUEUE_PAGE_SIZE));
  const href = (over: { status?: string; page?: number }) => {
    const qs = new URLSearchParams();
    const st = over.status ?? status;
    if (st !== "pending") qs.set("status", st);
    if (over.page && over.page > 1) qs.set("page", String(over.page));
    const q = qs.toString();
    return q ? `/admin/media/alt-text?${q}` : "/admin/media/alt-text";
  };

  return (
    <>
      <AdminHeader
        title="Alt text suggestions"
        breadcrumbs={[{ href: "/admin/media", label: "Media" }]}
        description={
          <>
            Alt text a vision model suggested for images in the media library. Nothing is written to an image until you accept: check that the text describes what is visible, in at most 125 characters, and names no one. The model is set in{" "}
            <Link href={settingsHref("media-alt-text")} className="link">
              Editorial → Editorial Settings → Writing → Images → AI alt text
            </Link>
            .
          </>
        }
      />
      <PagePicker label="Show" options={MEDIA_PICKER} current={"alt-text"} />
      <Flash ok={sp.ok} error={sp.error} />
      <div className="mb-6 empty:hidden">
        <AltTextBulk initial={run} isAdmin={viewer.role === "admin"} showReviewLink={false} />
      </div>
      <nav aria-label="Suggestions by state" className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Link
            key={t.status}
            href={href({ status: t.status })}
            aria-current={t.status === status ? "page" : undefined}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${t.status === status ? "bg-accent-soft text-accent-text" : "text-fg-muted hover:bg-surface-sunken"}`}
          >
            {t.label} ({queue.counts[t.status]})
          </Link>
        ))}
      </nav>
      <AltTextQueue key={`${status}-${page}`} items={queue.items} status={status} />
      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center justify-between gap-4 text-sm">
          {page > 1 ? <Link href={href({ page: page - 1 })} className="rounded-lg px-3 py-2 font-medium underline">← Previous</Link> : <span />}
          <span className="text-fg-subtle">Page {page} of {pages}</span>
          {page < pages ? <Link href={href({ page: page + 1 })} className="rounded-lg px-3 py-2 font-medium underline">Next →</Link> : <span />}
        </nav>
      )}
    </>
  );
}
