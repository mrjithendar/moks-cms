import { AdminHeader } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { BrokenLinks } from "@/components/seo/BrokenLinks";
import { LocalTime } from "@/components/LocalTime";
import { Empty, Section } from "@/components/seo/ui";
import { getDb } from "@/db";
import { linkProblems } from "@/lib/seo-intel/broken-links";

export const metadata = { title: "Broken links" };

/** Internal links → Broken links (D-318): the weekly link check's broken and moved links, and Check links now. */
export default async function BrokenLinksPage() {
  const problems = await linkProblems(await getDb());
  return (
    <>
      <AdminHeader title="Broken links" description="Links in published articles that fail or go through a redirect, from the weekly link check." />
      <Section title={`Broken links (${problems.broken.length})`} description={problems.lastRun ? undefined : "Not checked yet. The check runs weekly; run it now to start."}>
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm text-fg-muted">
          {problems.lastRun && <span>Last checked <LocalTime iso={problems.lastRun} /> · {Object.entries(problems.totals).map(([k, n]) => `${n} ${k}`).join(" · ")}</span>}
          <ApiButton url="/api/admin/seo/broken-links/check" label="Check links now" />
        </div>
        {problems.broken.length ? <BrokenLinks problems={problems.broken} /> : <Empty>No broken links found.</Empty>}
        {problems.redirected.length > 0 && (
          <details open className="mt-4"><summary className="cursor-pointer text-sm text-fg-muted">Moved links ({problems.redirected.length}): they work through a redirect; point them at the new URL</summary>
            <div className="mt-3"><BrokenLinks problems={problems.redirected} moved /></div>
          </details>
        )}
      </Section>
    </>
  );
}
