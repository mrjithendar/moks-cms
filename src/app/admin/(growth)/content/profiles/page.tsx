import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { Card } from "@/components/admin/ui";
import { ContentSettingsWorkspace } from "@/components/editorial/ContentSettingsWorkspace";
import { ProfileStudio } from "@/components/news/ProfileStudio";
import { StyleReviewButton } from "@/components/news/StyleReviewButton";
import { listJobs, listProfiles } from "@/lib/news/service";

export const metadata = { title: "Content profiles & playground" };

/**
 * Editorial calendar → Settings → Profiles & playground: the writing profiles (with the A/B playground), then the image
 * profiles, each with the content flows that write with them (D-166: one after the other instead of two tabs).
 */
export default async function ContentProfilesPage() {
  const db = await getDb();
  const [writing, image, jobs] = await Promise.all([listProfiles("writing"), listProfiles("image"), listJobs()]);
  const clusters = rowsOf<{ id: string; title: string; source_count: number }>(await db.execute(sql`select id, title, source_count from news_clusters where last_seen > now() - interval '4 days' order by source_count desc, last_seen desc limit 40`));
  const plain = <T,>(v: T) => JSON.parse(JSON.stringify(v)) as T;
  const writes = (j: (typeof jobs)[number]) => (j.config.output === "article" ? "blog articles" : "news stories");
  // Which jobs write with each profile (crew-jobs plan PR 5): a profile is shared by every job that names it.
  const usedBy = (key: string, kind: "writing" | "image") => jobs.filter((j) => (kind === "writing" ? j.writing_profile_key : j.image_profile_key) === key);
  const keys = (rows: Record<string, unknown>[]) => [...new Set(rows.map((r) => String(r.key)))];
  return (
    <ContentSettingsWorkspace current="profiles" description="Versioned writing and image profiles that content flows write with. Proposed versions come from the weekly style review of your edits; nothing is applied until you approve it." actions={<StyleReviewButton />}>
      <div className="space-y-8">
        {(["writing", "image"] as const).map((kind, i) => (
          <section key={kind} aria-labelledby={`${kind}-profiles-h`} className={`space-y-4 ${i > 0 ? "border-t border-line pt-8" : ""}`}>
            <div className="min-w-0">
              <h3 id={`${kind}-profiles-h`} className="text-lg font-semibold text-fg">
                {kind === "writing" ? "Writing profiles" : "Image profiles"}
              </h3>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">
                {kind === "writing" ? "How content flows write: style, structure, tone, audience, banned phrases and required sections, with an A/B playground." : "How content flows draw covers: the provider, style and negative prompts, and variants."}
              </p>
            </div>
            <ProfileStudio
              kind={kind}
              profiles={plain(kind === "writing" ? writing : image) as never}
              jobs={jobs.map((j) => ({ value: j.id, label: `${j.name} (writes ${writes(j)})` }))}
              clusters={clusters.map((c) => ({ value: c.id, label: `${c.title.slice(0, 80)} (${c.source_count} src)` }))}
            />
            <Card>
              <h4 className="text-sm font-semibold text-fg">Which content flows write with each {kind} profile</h4>
              <ul className="mt-3 space-y-2 text-sm">
                {keys(kind === "writing" ? writing : image).map((key) => {
                  const by = usedBy(key, kind);
                  return (
                    <li key={key} className="[overflow-wrap:anywhere]">
                      <code className="text-xs">{key}</code>
                      <span className="text-fg-muted"> · {by.length ? by.map((j) => `${j.name} (${writes(j)})`).join(", ") : "no content flow yet"}</span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          </section>
        ))}
      </div>
    </ContentSettingsWorkspace>
  );
}
