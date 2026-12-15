import { and, count, desc, eq, gte, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import { FilterFold } from "@/components/admin/FilterFold";
import { Flash, type FlashParams } from "@/components/admin/Flash";
import { AdminHeader } from "@/components/admin/ui";
import { PagePicker } from "@/components/admin/PagePicker";
import { MEDIA_PICKER } from "@/lib/admin-views";
import { Button, Input, Select } from "@/components/ui/form";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import { mediaSrc, mediaUsage, MEDIA_DETAIL_LIMITS } from "@/lib/media";
import { altRunStatus } from "@/lib/media-gen/alt-text";
import { requireRole } from "@/lib/session";
import { MEDIA_KINDS, storageReady } from "@/lib/storage";
import { uploadDestinations } from "@/lib/video-publish";
import { AltTextBulk } from "./AltTextBulk";
import { MediaLibrary, type LibraryItem } from "./MediaLibrary";
import { UploadFold } from "./UploadFold";

export const metadata = { title: "Media" };

const PAGE_SIZE = 48;
/** "Select all matching" offers at most this many ids: what one bulk delete handles (deleteMediaMany). */
const SELECT_ALL_MAX = 200;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const TZ = "Asia/Kolkata";

const size = (n: number) => (n > 1024 * 1024 * 1024 ? `${(n / 1024 ** 3).toFixed(2)} GB` : n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

/** The Markdown an author pastes to use the file. */
function snippet(m: { id: string; filename: string; kind: string; alt: string }) {
  const src = mediaSrc(m);
  if (m.kind === "images") return `![${m.alt}](${src})`;
  if (m.kind === "videos") return `::video{src="${src}"}`;
  if (m.kind === "audio") return `::audio{src="${src}"}`;
  return `[${m.alt || m.filename}](${src})`;
}

const monthLabel = (ym: string) => new Date(`${ym}-15T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Media library, modelled on WordPress: grid or list view, filters by type, month and missing alt text, search,
 * attachment details (alt text, title, caption, description, where it is used), bulk delete, drag-and-drop upload,
 * AI alt text suggestions (one image, or every image missing it; D-132).
 */
export default async function MediaPage({ searchParams }: { searchParams: FlashParams }) {
  const viewer = await requireRole("admin", "author");
  const sp = await searchParams;
  const kind = MEDIA_KINDS.find((k) => k === sp.kind);
  const month = sp.month && MONTH.test(sp.month) ? sp.month : undefined;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const missingAlt = sp.alt === "missing";
  // Usage is computed (posts, pages and site settings that name the file), so this filter runs over all matching files.
  const usageFilter = sp.usage === "unused" || sp.usage === "used" ? sp.usage : undefined;
  const view = sp.view === "list" ? "list" : "grid";
  const page = Math.max(1, Math.floor(Number(sp.page) || 1));
  const m = schema.media;
  const like = q ? `%${q.replace(/[%_\\]/g, "\\$&")}%` : undefined;
  const monthStart = month ? sql`(${`${month}-01`}::date::timestamp at time zone ${TZ})` : undefined;
  const where: SQL | undefined = and(
    eq(m.status, "ready"),
    kind ? eq(m.kind, kind) : undefined,
    like ? or(ilike(m.filename, like), ilike(m.alt, like), ilike(m.title, like), ilike(m.caption, like), sql`${m.tags}::text ilike ${like}`) : undefined,
    missingAlt ? and(eq(m.kind, "images"), eq(m.alt, "")) : undefined,
    monthStart ? and(gte(m.createdAt, monthStart), lt(m.createdAt, sql`${monthStart} + interval '1 month'`)) : undefined,
  );

  const db = await getDb();
  // Every ready file's usage, once: the unused count for the notice, and the Usage filter.
  const allReady = await db.select({ id: m.id, bytes: m.sizeBytes, createdAt: m.createdAt }).from(m).where(eq(m.status, "ready")).orderBy(desc(m.createdAt));
  const allUsage = await mediaUsage(allReady.map((r) => r.id));
  const unused = allReady.filter((r) => (allUsage.get(r.id) ?? 0) === 0);
  const unusedBytes = unused.reduce((n, r) => n + Number(r.bytes ?? 0), 0);
  // With the Usage filter: the matching ids (other filters in SQL, usage here), then this page of them.
  const matching = usageFilter
    ? (await db.select({ id: m.id }).from(m).where(where).orderBy(desc(m.createdAt))).map((r) => r.id).filter((id) => ((allUsage.get(id) ?? 0) === 0) === (usageFilter === "unused"))
    : null;
  const pageIds = matching?.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) ?? null;
  const [rows, [total], ready, months, [totals]] = await Promise.all([
    db
      .select({ media: m, uploader: schema.user.name })
      .from(m)
      .leftJoin(schema.user, eq(schema.user.id, m.uploadedBy))
      .where(pageIds ? (pageIds.length ? inArray(m.id, pageIds) : sql`false`) : where)
      .orderBy(desc(m.createdAt))
      .limit(PAGE_SIZE)
      .offset(pageIds ? 0 : (page - 1) * PAGE_SIZE),
    matching ? Promise.resolve([{ n: matching.length }]) : db.select({ n: count() }).from(m).where(where),
    storageReady(),
    db
      .execute(sql`select to_char(created_at at time zone ${TZ}, 'YYYY-MM') as ym, count(*)::int as n from media where status = 'ready' group by 1 order by 1 desc limit 60`)
      .then((r) => rowsOf<{ ym: string; n: number }>(r)),
    db
      .select({
        files: count(),
        bytes: sql<number>`coalesce(sum(${m.sizeBytes}), 0)::bigint`,
        noAlt: sql<number>`count(*) filter (where ${m.kind} = 'images' and ${m.alt} = '')::int`,
      })
      .from(m)
      .where(eq(m.status, "ready")),
  ]);
  const pages = Math.max(1, Math.ceil((total?.n ?? 0) / PAGE_SIZE));
  const usage = allUsage;
  const items: LibraryItem[] = rows.map(({ media: x, uploader }) => ({
    id: x.id,
    src: mediaSrc(x),
    filename: x.filename,
    kind: x.kind,
    contentType: x.contentType,
    alt: x.alt,
    title: x.title,
    caption: x.caption,
    description: x.description,
    tags: x.tags,
    width: x.width,
    height: x.height,
    size: size(x.sizeBytes),
    visibility: x.visibility,
    onLegacyStorage: x.storageBackend !== "r2",
    uploadedAt: x.createdAt.toISOString(),
    uploadedBy: uploader ?? "—",
    uses: usage.get(x.id) ?? 0,
    snippet: snippet(x),
  }));

  const params = (over: Record<string, string | undefined>) => {
    const merged = { kind, month, q: q || undefined, alt: missingAlt ? "missing" : undefined, usage: usageFilter, view: view === "list" ? "list" : undefined, page: undefined, ...over };
    const qs = new URLSearchParams(Object.entries(merged).filter((e): e is [string, string] => Boolean(e[1]))).toString();
    return qs ? `/admin/media?${qs}` : "/admin/media";
  };
  const noAlt = Number(totals?.noAlt ?? 0);
  // AI alt text (D-132): the bulk run's progress and the review queue's size.
  const altStatus = await altRunStatus();

  return (
    <>
      <AdminHeader
        title="Media library"
        description={
          <>
            <Link href="/admin/media/generate" className="link">✨ Generate images and video</Link> · {totals?.files ?? 0} file(s) · {size(Number(totals?.bytes ?? 0))} in media storage. Links (<code className="text-xs">/media/…</code>) never change, even if the storage does.
          </>
        }
      />
      <PagePicker label="Show" options={MEDIA_PICKER} current="library" />
      <Flash ok={sp.ok} error={sp.error} />
      {/* Before the first image (UI plan phase 5, D-336): one Upload button that opens in place, then the notices as
          one line each in one box, then the filters (folded on a phone). */}
      {ready ? (
        <UploadFold destinations={await uploadDestinations()} defaultOpen={sp.upload === "1"} />
      ) : (
        <p className="mb-4 rounded-xl border border-info-line bg-info-soft px-4 py-2.5 text-sm text-info-strong">
          Uploads are off until media storage is set up. <Link href="/admin/settings/integrations?section=media-storage" className="font-semibold underline">Set up Cloudflare R2 or Amazon S3</Link>
        </p>
      )}

      <div className="mb-4 divide-y divide-line rounded-xl border border-line bg-surface text-sm empty:hidden">
        {unused.length > 0 && usageFilter !== "unused" && (
          <p className="px-4 py-2.5 text-fg-muted">
            {unused.length} file(s) ({size(unusedBytes)}) not used anywhere.{" "}
            <Link href={params({ usage: "unused", alt: undefined })} className="font-semibold text-fg underline">Review unused</Link>
          </p>
        )}
        {noAlt > 0 && !missingAlt && (
          <p className="px-4 py-2.5 text-fg-muted">
            {noAlt} image(s) have no alt text.{" "}
            <Link href={params({ alt: "missing", kind: undefined })} className="font-semibold text-fg underline">Show them</Link>
          </p>
        )}
        <AltTextBulk initial={altStatus} isAdmin={viewer.role === "admin"} compact />
      </div>

      <FilterFold
        clearHref={params({ kind: undefined, month: undefined, q: undefined, alt: undefined, usage: undefined })}
        active={[
          ...(kind ? [{ label: `Type: ${kind[0]!.toUpperCase() + kind.slice(1)}`, href: params({ kind: undefined }) }] : []),
          ...(month ? [{ label: monthLabel(month), href: params({ month: undefined }) }] : []),
          ...(usageFilter ? [{ label: usageFilter === "unused" ? "Unused" : "In use", href: params({ usage: undefined }) }] : []),
          ...(missingAlt ? [{ label: "Missing alt text", href: params({ alt: undefined }) }] : []),
          ...(q ? [{ label: `Contains “${q}”`, href: params({ q: undefined }) }] : []),
        ]}
      >
        <form className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-surface p-3" role="search" aria-label="Filter media">
          {view === "list" && <input type="hidden" name="view" value="list" />}
          <label className="sr-only" htmlFor="f-kind">Type</label>
          <div className="w-full min-[420px]:w-44">
            <Select id="f-kind" name="kind" defaultValue={kind ?? ""}>
              <option value="">All media items</option>
              {MEDIA_KINDS.map((k) => <option key={k} value={k}>{k[0]!.toUpperCase() + k.slice(1)}</option>)}
            </Select>
          </div>
          <label className="sr-only" htmlFor="f-month">Month</label>
          <div className="w-full min-[420px]:w-52">
            <Select id="f-month" name="month" defaultValue={month ?? ""}>
              <option value="">All dates</option>
              {months.map((x) => <option key={x.ym} value={x.ym}>{monthLabel(x.ym)} ({x.n})</option>)}
            </Select>
          </div>
          <label className="sr-only" htmlFor="f-usage">Usage</label>
          <div className="w-full min-[420px]:w-44">
            <Select id="f-usage" name="usage" defaultValue={usageFilter ?? ""}>
              <option value="">Used or not</option>
              <option value="unused">Unused</option>
              <option value="used">In use</option>
            </Select>
          </div>
          <label className="flex min-h-10 items-center gap-2 px-2 text-sm text-fg-muted">
            <input type="checkbox" name="alt" value="missing" defaultChecked={missingAlt} /> Missing alt text
          </label>
          <div className="ml-auto flex min-w-0 flex-1 gap-2 sm:max-w-xs">
            <label className="sr-only" htmlFor="f-q">Search media</label>
            <Input id="f-q" name="q" type="search" defaultValue={q} placeholder="Search media…" />
            <Button type="submit" variant="secondary">Filter</Button>
          </div>
        </form>
      </FilterFold>

      <MediaLibrary
        items={items}
        view={view}
        viewHrefs={{ grid: params({ view: undefined, page: page > 1 ? String(page) : undefined }), list: params({ view: "list", page: page > 1 ? String(page) : undefined }) }}
        limits={MEDIA_DETAIL_LIMITS}
        total={total?.n ?? 0}
        filtered={Boolean(kind || month || q || missingAlt || usageFilter)}
        matchingIds={matching && matching.length > PAGE_SIZE ? matching.slice(0, SELECT_ALL_MAX) : undefined}
        clearHref="/admin/media"
      />

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center justify-between gap-4 text-sm">
          {page > 1 ? <Link href={params({ page: page - 1 > 1 ? String(page - 1) : undefined })} className="rounded-lg px-3 py-2 font-medium underline">← Newer</Link> : <span />}
          <span className="text-fg-subtle">Page {page} of {pages}</span>
          {page < pages ? <Link href={params({ page: String(page + 1) })} className="rounded-lg px-3 py-2 font-medium underline">Older →</Link> : <span />}
        </nav>
      )}
    </>
  );
}
