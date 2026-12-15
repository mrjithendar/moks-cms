import Link from "@/components/admin/AdminLink";
import { LocalTime } from "@/components/LocalTime";
import { Flash, type FlashParams } from "@/components/admin/Flash";
import { AdminHeader, Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { Alert } from "@/components/ui/form";
import { formatBytes } from "@/lib/backup/format";
import { activeExport, exportView, MEDIA_UNAVAILABLE, mediaExportAvailable, recentExports } from "@/lib/content-export/jobs";
import { requireRole } from "@/lib/session";
import { settingsHref } from "@/lib/settings-areas";
import { cancelExportAction } from "./actions";
import { ExportActivity } from "./ExportActivity";
import { ExportForm } from "./ExportForm";
import { ImportForm } from "./ImportForm";

export const metadata = { title: "Export & import" };
export const dynamic = "force-dynamic";

/**
 * Tools → Export & import (D-138): the site's content as portable files (docs/CONTENT_EXPORT.md), and the import of
 * such files as drafts. Backups (Tools → Backups) are for restoring this site; this is for moving content elsewhere.
 */
export default async function ExportPage({ searchParams }: { searchParams: FlashParams }) {
  const me = await requireRole("admin");
  const [mediaAvailable, active, recent, sp] = await Promise.all([mediaExportAvailable(), activeExport(), recentExports(10), searchParams]);
  return (
    <>
      <AdminHeader
        title="Export & import"
        description="Your posts and pages as portable files: one Markdown (or JSON) file per post and page with every field, plus categories, tags, authors, redirects and a list of the media they use. Import such a file here or on another moks-cms site: everything comes in as drafts."
        actions={<Link href="/admin/backups" className="text-sm text-fg-muted underline">Backups (to restore this site)</Link>}
      />
      <Flash ok={sp.ok} error={sp.error} />
      <div className="space-y-6">
        {me.demo && <Alert tone="info">Demo accounts can look at this page but cannot export or import.</Alert>}
        {active && <ExportActivity key={active.id} initial={exportView(active)} cancel={cancelExportAction} />}
        <Card>
          <h2 className="text-base font-semibold text-fg">Export</h2>
          <p className="mb-4 mt-1 text-sm text-fg-muted">
            Never included: email addresses, passwords or their hashes, sessions, API keys, tokens or other secrets. Authors are their public profile (name, slug, bio). The format is described in docs/CONTENT_EXPORT.md.
          </p>
          <ExportForm
            mediaAvailable={mediaAvailable}
            disabled={me.demo === true}
            mediaMessage={mediaAvailable ? "" : MEDIA_UNAVAILABLE}
          />
          {!mediaAvailable && (
            <p className="mt-3 text-sm text-fg-muted">
              <Link href={settingsHref("media-storage")} className="link">Set up media storage</Link> to include media files.
            </p>
          )}
        </Card>

        {recent.length > 0 && (
          <section aria-labelledby="exports-title" className="space-y-3">
            <h2 id="exports-title" className="text-base font-semibold text-fg">Exports with media files</h2>
            <Table head={<tr><th className={th}>Asked for</th><th className={th}>Status</th><th className={th}>Contents</th><th className={th}>Download</th></tr>}>
              {recent.map((r) => {
                const v = exportView(r);
                const live = v.downloadable;
                return (
                  <tr key={v.id}>
                    <td className={`${td} min-w-40`}>
                      <LocalTime iso={v.createdAt} />
                      <div className="text-xs text-fg-subtle [overflow-wrap:anywhere]">by {v.requestedBy}</div>
                    </td>
                    <td className={`${td} min-w-40`}>
                      <StatusPill status={v.status} />
                      {v.error && <div className="mt-1 text-xs [overflow-wrap:anywhere]">{v.error}</div>}
                    </td>
                    <td className={td}>
                      {v.counts ? `${v.counts.posts ?? 0} posts, ${v.counts.pages ?? 0} pages, ${v.counts.mediaFiles ?? 0} media files` : "—"}
                      {v.sizeBytes ? ` · ${formatBytes(v.sizeBytes)}` : ""}
                      {v.warnings.length > 0 && (
                        <details className="mt-1 text-xs">
                          <summary className="cursor-pointer">{v.warnings.length} warning(s)</summary>
                          <ul className="mt-1 list-disc pl-4">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                        </details>
                      )}
                    </td>
                    <td className={td}>
                      {live && !me.demo ? (
                        <>
                          <a href={`/api/admin/content-export/${v.id}/download`} className="link">Download {v.filename}</a>
                          <div className="text-xs text-fg-subtle">Link valid 15 minutes from the click; deleted <LocalTime iso={v.expiresAt!} /></div>
                        </>
                      ) : v.status === "expired" || (v.status === "completed" && !live) ? (
                        "Expired (deleted)"
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
            </Table>
          </section>
        )}

        <Card>
          <h2 className="text-base font-semibold text-fg">Import</h2>
          <p className="mb-4 mt-1 text-sm text-fg-muted">
            Posts become drafts, never published and never written over an existing post: a slug that is taken gets a new one, which the report shows. Pages have no draft state, so they go to Pages → Trash; restoring one publishes it. Missing categories are created from the export; nobody&apos;s account is created: a byline whose slug matches an author here keeps that author, any other becomes yours. Redirects and media files are not imported.
          </p>
          <ImportForm disabled={me.demo === true} />
        </Card>
      </div>
    </>
  );
}
