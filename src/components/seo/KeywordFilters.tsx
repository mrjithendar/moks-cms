import { Suspense } from "react";
import { FilterFold } from "@/components/admin/FilterFold";
import { FilterChips, SavedViews } from "@/components/seo/table-kit";
import { INTENTS, type KwParams } from "@/lib/seo-intel/keywords";

const CHIP: Record<string, (v: string) => string> = {
  posMin: (v) => `Position ≥ ${v}`, posMax: (v) => `Position ≤ ${v}`, imprMin: (v) => `Impressions ≥ ${v}`, intent: (v) => `Intent: ${v}`, cluster: (v) => `Cluster #${v}`,
  device: (v) => `Device: ${v}`, country: (v) => `Country: ${v.toUpperCase()}`, brand: (v) => (v === "brand" ? "Brand only" : v === "non_brand" ? "Non-brand" : "All"), q: (v) => `Contains “${v}”`, tracked: () => "Tracked only",
};

/** Chip text for the active filters, formatted here: FilterChips is a Client Component and can't receive functions. */
function chipLabels(sp: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(sp).flatMap(([k, v]) => (v && CHIP[k] ? [[k, CHIP[k](v)]] : [])));
}

/**
 * The keyword report's filter form, saved views, CSV export and active-filter chips: Keywords (its query views) and
 * Content opportunities → Content gaps (D-318) share them. `view`: kept in the form as a hidden field (Keywords' open
 * view); `exportQuery`: the export's query (the view and the filters).
 */
export function KeywordFilters({ p, sp, view, exportQuery, clusters, views }: {
  p: KwParams;
  sp: Record<string, string | undefined>;
  view?: string;
  exportQuery: URLSearchParams;
  clusters: { id: number; parent: string; n: number }[];
  views: { name: string; params: Record<string, string> }[];
}) {
  const input = "min-h-11 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg md:min-h-10";
  // On a phone the form folds behind "Filters (n active)" (D-332); the chips below stay in view.
  const labels = chipLabels(sp);
  return (
    <>
      <FilterFold count={Object.keys(labels).length} className="mb-3">
      <form method="get" aria-label="Filters" className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-surface p-3">
        {view && <input type="hidden" name="view" value={view} />}
        <label className="grid gap-1 text-xs text-fg-subtle">Period<select name="days" defaultValue={String(p.days)} className={input}><option value="7">7 days</option><option value="28">28 days</option><option value="90">90 days</option></select></label>
        <label className="grid gap-1 text-xs text-fg-subtle">Contains<input name="q" defaultValue={p.q ?? ""} className={`${input} w-40`} /></label>
        <label className="grid gap-1 text-xs text-fg-subtle">Position<span className="flex gap-1"><input name="posMin" inputMode="decimal" defaultValue={p.posMin ?? ""} placeholder="min" className={`${input} w-16`} /><input name="posMax" inputMode="decimal" defaultValue={p.posMax ?? ""} placeholder="max" className={`${input} w-16`} /></span></label>
        <label className="grid gap-1 text-xs text-fg-subtle">Impr. ≥<input name="imprMin" inputMode="numeric" defaultValue={p.imprMin ?? ""} className={`${input} w-20`} /></label>
        <label className="grid gap-1 text-xs text-fg-subtle">Intent<select name="intent" defaultValue={p.intent ?? ""} className={input}><option value="">Any</option>{INTENTS.map((i) => <option key={i} value={i}>{i}</option>)}</select></label>
        <label className="grid gap-1 text-xs text-fg-subtle">Cluster<select name="cluster" defaultValue={p.cluster ? String(p.cluster) : ""} className={`${input} max-w-48`}><option value="">Any</option>{clusters.slice(0, 100).map((c) => <option key={c.id} value={c.id}>{c.parent} ({c.n})</option>)}</select></label>
        <label className="grid gap-1 text-xs text-fg-subtle">Device<select name="device" defaultValue={p.device ?? ""} className={input}><option value="">All</option><option value="desktop">Desktop</option><option value="mobile">Mobile</option><option value="tablet">Tablet</option></select></label>
        <label className="grid gap-1 text-xs text-fg-subtle">Country<input name="country" defaultValue={p.country ?? ""} placeholder="ind" maxLength={3} className={`${input} w-16`} /></label>
        <label className="grid gap-1 text-xs text-fg-subtle">Brand<select name="brand" defaultValue={p.brand} className={input}><option value="all">All</option><option value="non_brand">Non-brand</option><option value="brand">Brand</option></select></label>
        <button className="min-h-11 rounded-md bg-accent px-3 text-sm font-semibold text-on-accent md:min-h-10">Apply</button>
        <div className="ml-auto flex flex-wrap gap-2">
          <Suspense><SavedViews page="keywords" views={views} /></Suspense>
          <a href={`/api/admin/seo/keywords/export?${exportQuery}`} className="inline-flex min-h-10 items-center rounded-md border border-line-strong px-3 text-sm">Export CSV</a>
        </div>
      </form>
      </FilterFold>
      <Suspense><FilterChips labels={labels} /></Suspense>
    </>
  );
}
