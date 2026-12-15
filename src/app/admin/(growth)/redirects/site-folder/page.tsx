import Link from "@/components/admin/AdminLink";
import { AdminHeader, Table, td, th } from "@/components/admin/ui";
import { Badge } from "@/components/seo/badges";
import { Empty, Section } from "@/components/seo/ui";
import { Button, buttonClass, Field, Input } from "@/components/ui/form";
import { requireRole } from "@/lib/session";
import { REDIRECTS_PATH, searchFileRules } from "@/lib/redirect-manager";

export const metadata = { title: "Site folder rules" };

const SITE_FOLDER_PATH = `${REDIRECTS_PATH}/site-folder`;

/** Rows of the site folder's rules shown at once (a display constant; search narrows them). */
const FILE_RULES_SHOWN = 200;

/**
 * Redirects → Site folder rules (D-318): the read-only redirects and 410 paths of the site's repository
 * (config/redirects.json, config/gone.json), which come before the database rows on Redirects.
 */
export default async function SiteFolderRulesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireRole("admin");
  const q = (await searchParams).q?.trim() ?? "";
  const files = searchFileRules(q);
  return (
    <>
      <AdminHeader title="Site folder rules" description="Redirects and 410 Gone paths kept in the site's repository. They come before the redirects you add on Redirects, so a path listed here cannot be added there." />
      <Section
        title={`Site folder (${files.length.toLocaleString("en")}${q ? " matching" : ""}, read-only)`}
        description="From the site's repository: config/gone.json (410 Gone) and config/redirects.json (308). The server reads them when it starts and applies them before the database rows; change them in the site folder, not here."
      >
        <form method="get" className="mb-3 flex flex-wrap items-end gap-3" aria-label="Search the site folder's rules">
          <Field label="Search" htmlFor="file-rule-q">
            <Input id="file-rule-q" name="q" type="search" defaultValue={q} placeholder="Part of a path" className="min-w-56" />
          </Field>
          <Button type="submit" variant="secondary">Show</Button>
          {q && <Link href={SITE_FOLDER_PATH} className={buttonClass("ghost")}>Clear</Link>}
        </form>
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
