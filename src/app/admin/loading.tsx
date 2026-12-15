/**
 * Shown inside the admin shell while a page's data loads. A plain outline of what most admin pages are (UI plan phase 5,
 * D-337): the page header (name, one sentence, the line under it, as AdminHeader draws it) and one list of rows. It used
 * to draw four figure boxes and a large block, which few pages have, so the page jumped when it arrived.
 */
export default function AdminLoading() {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="mb-6 border-b border-line pb-4 sm:mb-8 sm:pb-6">
        <div className="skeleton h-8 w-48 max-w-full" />
        <div className="skeleton mt-2.5 h-4 w-96 max-w-full" />
      </div>
      <div className="overflow-hidden rounded-xl border border-line bg-surface">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="border-t border-line px-4 py-3.5 first:border-t-0">
            <div className="skeleton h-4 w-2/3 max-w-sm" />
            <div className="skeleton mt-2 h-3 w-1/3 max-w-48" />
          </div>
        ))}
      </div>
    </div>
  );
}
