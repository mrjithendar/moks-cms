import Link from "next/link";
import { Flash } from "@/components/admin/Flash";
import { AdminHeader, Card, Table, td, th } from "@/components/admin/ui";
import { LocalTime } from "@/components/LocalTime";
import { Badge } from "@/components/seo/badges";
import { Empty, fmtWhen, Section } from "@/components/seo/ui";
import { Button, buttonClass, Field, Input, Select } from "@/components/ui/form";
import { adminActor } from "@/lib/admin";
import { flash } from "@/lib/flash";
import { requireRole } from "@/lib/session";
import {
  deleteRedirect,
  getRedirect,
  isExternalTarget,
  listRedirects,
  MAX_URL_LENGTH,
  REDIRECT_SORTS,
  REDIRECTS_PATH,
  redirectShadow,
  redirectTotals,
  saveRedirect,
  searchFileRules,
  type RedirectSort,
} from "@/lib/redirect-manager";

export const metadata = { title: "Redirects" };

type Params = Promise<Record<string, string | undefined>>;

/** Rows of the site folder's rules shown at once (a display constant; search narrows them). */
const FILE_RULES_SHOWN = 200;

/** Back to the form with what was typed, so a refused save can be corrected (`retry` = these values, not the row's). */
function formBack(form: FormData, original: string | null): string {
  const q = new URLSearchParams({ retry: "1" });
  if (original) q.set("edit", original);
  for (const k of ["from", "to"]) {
    const v = String(form.get(k) ?? "").slice(0, MAX_URL_LENGTH);
    if (v) q.set(k, v);
  }
  if (form.get("external")) q.set("external", "1");
  if (form.get("gone")) q.set("gone", "1");
  return `${REDIRECTS_PATH}?${q}#add`;
}

/** The list's search, sort and page, kept across a delete. */
function listBack(form: FormData): string {
  const q = new URLSearchParams();
  for (const k of ["q", "sort", "page"]) {
    const v = String(form.get(k) ?? "").slice(0, 200);
    if (v) q.set(k, v);
  }
  return q.size ? `${REDIRECTS_PATH}?${q}` : REDIRECTS_PATH;
}

async function save(form: FormData) {
  "use server";
  const actor = await adminActor();
  const original = String(form.get("original") ?? "") || null;
  await flash(formBack(form, original), async () => (await saveRedirect(actor, original, Object.fromEntries(form))).message);
}

async function remove(form: FormData) {
  "use server";
  const actor = await adminActor();
  const from = String(form.get("from") ?? "");
  await flash(listBack(form), async () => {
    await deleteRedirect(actor, from);
    return `Deleted the redirect from ${from}. That address answers 404 again unless something is published there.`;
  });
}

function Check({ name, checked, title, children }: { name: string; checked: boolean; title: string; children: string }) {
  return (
    <label className="flex items-start gap-2.5 text-sm text-fg-muted">
      <input type="checkbox" name={name} defaultChecked={checked} className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <span className="font-medium text-fg">{title}</span> {children}
      </span>
    </label>
  );
}

export default async function RedirectsPage({ searchParams }: { searchParams: Params }) {
  await requireRole("admin");
  const sp = await searchParams;
  const sort: RedirectSort = sp.sort && sp.sort in REDIRECT_SORTS ? (sp.sort as RedirectSort) : "newest";
  const q = sp.q?.trim() ?? "";
  // After a successful save the form starts empty again.
  const fresh = Boolean(sp.ok);
  const editing = !fresh && sp.edit ? await getRedirect(sp.edit) : null;
  const retry = !fresh && sp.retry === "1";
  const form = retry
    ? { from: sp.from ?? "", to: sp.to ?? "", external: sp.external === "1", gone: sp.gone === "1" }
    : editing
      ? { from: editing.fromPath, to: editing.gone ? "" : editing.toPath, external: isExternalTarget(editing.toPath), gone: editing.gone }
      : { from: fresh ? "" : (sp.from ?? ""), to: fresh ? "" : (sp.to ?? ""), external: false, gone: false };
  const original = editing?.fromPath ?? (retry && sp.edit ? sp.edit : null);
  const missing = !fresh && sp.edit && !editing && !retry ? `There is no redirect from ${sp.edit}.` : undefined;

  const [list, totals] = await Promise.all([listRedirects({ q, sort, page: Number(sp.page) || 1 }), redirectTotals()]);
  const shadows = await Promise.all(list.rows.map((r) => redirectShadow(r.fromPath)));
  const files = searchFileRules(q);
  const keep = (page: number) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (sort !== "newest") p.set("sort", sort);
    if (page > 1) p.set("page", String(page));
    return p.size ? `?${p}` : REDIRECTS_PATH;
  };

  return (
    <>
      <AdminHeader
        title="Redirects"
        description="Old addresses and where they go now. A renamed post, page or category adds its redirect by itself; add one here for any other old address, or answer 410 Gone for an address that is gone for good. The site folder's own rules (config/redirects.json, config/gone.json) come first and are shown read-only below."
      />
      <Flash ok={sp.ok} error={sp.error ?? missing} />

      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        {([["Redirects", totals.redirects], ["410 Gone", totals.gone], ["Hits (all rows)", totals.hits]] as const).map(([label, n]) => (
          <Card key={label} className="!p-4">
            <p className="text-sm text-fg-subtle">{label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{n.toLocaleString("en")}</p>
          </Card>
        ))}
      </div>

      <div id="add" className="mb-8 scroll-mt-24">
        <Card>
          <h2 className="mb-1 font-semibold text-fg [overflow-wrap:anywhere]">{original ? `Edit the redirect from ${original}` : "Add a redirect"}</h2>
          <p className="mb-4 text-sm text-fg-muted">
            Saving checks it first: the old path must show nothing now (no redirect from a live page), the target is a path on this site unless External target is ticked, and there are no loops or chains (a target that already redirects is followed to its end, and redirects to the old path are pointed at the new target).
          </p>
          <form action={save} className="space-y-4">
            {original && <input type="hidden" name="original" value={original} />}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Old path" htmlFor="redirect-from" hint="Starts with /, without ?query. A full address of this site works too.">
                <Input id="redirect-from" name="from" defaultValue={form.from} required maxLength={MAX_URL_LENGTH} placeholder="/old-post" className="font-mono text-sm" autoComplete="off" />
              </Field>
              <Field label="Redirect to" htmlFor="redirect-to" hint="A path on this site, like /blog/new-post. Leave empty for 410 Gone.">
                <Input id="redirect-to" name="to" defaultValue={form.to} maxLength={MAX_URL_LENGTH} placeholder="/blog/new-post" className="font-mono text-sm" autoComplete="off" />
              </Field>
            </div>
            <div className="space-y-2">
              <Check name="external" checked={form.external} title="External target:">the target is a full https:// address on another site. Without this tick only paths on this site are accepted.</Check>
              <Check name="gone" checked={form.gone} title="410 Gone:">removed for good. The old path answers 410 so search engines drop it; no redirect, the target is ignored.</Check>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button type="submit">{original ? "Save changes" : "Add redirect"}</Button>
              {original && <Link href={REDIRECTS_PATH} className={buttonClass("ghost")}>Cancel</Link>}
            </div>
          </form>
        </Card>
      </div>

      <Section
        title={`Database (${list.total.toLocaleString("en")}${q ? " matching" : ""})`}
        description="Answered with a 308 (or 410) before any page is drawn, and only while nothing is published at the old path: live content wins. Hits count every request a row answered; they are saved every few seconds."
      >
        <form method="get" className="mb-3 flex flex-wrap items-end gap-3" aria-label="Search redirects">
          <Field label="Search" htmlFor="redirect-q">
            <Input id="redirect-q" name="q" type="search" defaultValue={q} placeholder="Part of a path" className="min-w-56" />
          </Field>
          <Field label="Sort" htmlFor="redirect-sort">
            <Select id="redirect-sort" name="sort" defaultValue={sort}>
              {Object.entries(REDIRECT_SORTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
          <Button type="submit" variant="secondary">Show</Button>
          {(q || sort !== "newest") && <Link href={REDIRECTS_PATH} className={buttonClass("ghost")}>Clear</Link>}
        </form>
        {list.rows.length ? (
          <Table
            head={
              <tr>
                <th className={th}>Old path</th>
                <th className={th}>Answer</th>
                <th className={th}>Hits</th>
                <th className={th}>Last hit</th>
                <th className={th}>Added</th>
                <th className={th}><span className="sr-only">Actions</span></th>
              </tr>
            }
          >
            {list.rows.map((r, i) => (
              <tr key={r.fromPath}>
                <td className={`${td} min-w-48 [overflow-wrap:anywhere]`}>
                  <code className="text-xs text-fg">{r.fromPath}</code>
                  {shadows[i] && <span className="mt-1 block"><Badge t="amber" title="This row is not answering now">{shadows[i]}</Badge></span>}
                </td>
                <td className={`${td} min-w-48 [overflow-wrap:anywhere]`}>
                  {r.gone ? <Badge t="red">410 Gone</Badge> : (
                    <>
                      <code className="text-xs">{r.toPath}</code>
                      {isExternalTarget(r.toPath) && <span className="ml-1.5"><Badge t="violet">external</Badge></span>}
                    </>
                  )}
                </td>
                <td className={`${td} tabular-nums`}>{r.hits.toLocaleString("en")}</td>
                <td className={`${td} whitespace-nowrap`}>{fmtWhen(r.lastHitAt?.toISOString() ?? null)}</td>
                <td className={`${td} min-w-36`}>
                  <LocalTime iso={r.createdAt.toISOString()} style="date" />
                  <span className="block text-xs text-fg-subtle [overflow-wrap:anywhere]">{r.createdBy ?? "slug change"}</span>
                </td>
                <td className={`${td} whitespace-nowrap`}>
                  <div className="flex items-center gap-2">
                    <Link className={buttonClass("secondary", "sm")} href={`${REDIRECTS_PATH}?edit=${encodeURIComponent(r.fromPath)}#add`} aria-label={`Edit the redirect from ${r.fromPath}`}>Edit</Link>
                    <form action={remove}>
                      <input type="hidden" name="from" value={r.fromPath} />
                      {q && <input type="hidden" name="q" value={q} />}
                      {sort !== "newest" && <input type="hidden" name="sort" value={sort} />}
                      {list.page > 1 && <input type="hidden" name="page" value={list.page} />}
                      <Button type="submit" variant="ghost" size="sm" aria-label={`Delete the redirect from ${r.fromPath}`}>Delete</Button>
                    </form>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>{q ? "No redirect matches that search." : "No redirects in the database yet. Renamed slugs add theirs; add others above."}</Empty>
        )}
        {list.pages > 1 && (
          <nav aria-label="Pagination" className="mt-3 flex items-center gap-3 text-sm">
            {list.page > 1 ? <Link className="underline" href={keep(list.page - 1)}>Previous</Link> : <span className="text-fg-subtle">Previous</span>}
            <span className="text-fg-subtle">Page {list.page} of {list.pages}</span>
            {list.page < list.pages ? <Link className="underline" href={keep(list.page + 1)}>Next</Link> : <span className="text-fg-subtle">Next</span>}
          </nav>
        )}
      </Section>

      <Section
        title={`Site folder (${files.length.toLocaleString("en")}${q ? " matching" : ""}, read-only)`}
        description="From the site's repository: config/gone.json (410 Gone) and config/redirects.json (308). The server reads them when it starts and applies them before the database rows; change them in the site folder, not here."
      >
        {files.length ? (
          <>
            <Table head={<tr><th className={th}>Old path</th><th className={th}>Answer</th><th className={th}>Source</th></tr>}>
              {files.slice(0, FILE_RULES_SHOWN).map((r) => (
                <tr key={`${r.file}:${r.from}`}>
                  <td className={`${td} min-w-48 [overflow-wrap:anywhere]`}><code className="text-xs text-fg">{r.from}</code></td>
                  <td className={`${td} min-w-48 [overflow-wrap:anywhere]`}>{r.gone ? <Badge t="red">410 Gone</Badge> : <code className="text-xs">{r.to}</code>}</td>
                  <td className={`${td} whitespace-nowrap`}><Badge t="gray">{r.file}</Badge></td>
                </tr>
              ))}
            </Table>
            {files.length > FILE_RULES_SHOWN && <p className="mt-2 text-sm text-fg-subtle">Showing {FILE_RULES_SHOWN} of {files.length.toLocaleString("en")}. Search to narrow the list.</p>}
          </>
        ) : (
          <Empty>{q ? "No rule in the site folder matches that search." : "The site folder has no redirects or 410 paths."}</Empty>
        )}
      </Section>
    </>
  );
}
