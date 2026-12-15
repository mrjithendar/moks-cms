import { sql } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { SettingsAreaFrame } from "@/components/editorial/SettingsAreaFrame";
import { contentSettingsGroup, LIBRARY_PAGES } from "@/lib/content-settings";
import { TopicsEditor } from "@/components/news/TopicsEditor";
import { listTopics } from "@/lib/news/service";
import { settingsHref } from "@/lib/settings-areas";

export const metadata = { title: "Topic categories" };

/** Editorial → Editorial Settings → Content Types → Topic categories: the content topics every crew job classifies items into, each mapped to one of the site's categories. */
export default async function ContentTopicsPage() {
  const db = await getDb();
  const topics = await listTopics();
  const categories = rowsOf<{ slug: string; label: string }>(await db.execute(sql`select slug, label from category order by sort, slug`));
  const [m] = rowsOf<{ version: string; metrics: unknown; n_samples: number }>(await db.execute(sql`select version, metrics, n_samples from news_models where kind = 'classifier' and active`));
  const metrics = (typeof m?.metrics === "string" ? JSON.parse(m.metrics) : m?.metrics ?? {}) as { per_topic?: Record<string, never>; macro_f1?: number | null };
  return (
    <SettingsAreaFrame
      area={contentSettingsGroup("library")!}
      page={LIBRARY_PAGES.find((p) => p.id === "topics")!.label}
      description={
        <>
          Topics map to the site&apos;s own categories (Posts → Categories; no duplicates) and are shared by every content flow. Bootstrap labels with Claude and your category corrections become training labels; Retrain now trains the classifier (add a schedule for News topic training under Flows → Schedules to retrain on a timer). The editorial calendar&apos;s own suggestion topics are a different list:{" "}
          <Link className="link" href={settingsHref("topics")}>
            Validation &amp; planning → Topics &amp; keyword opportunities
          </Link>
          .
        </>
      }
    >
      <TopicsEditor
        topics={topics.map((t) => ({ slug: String(t.slug), label: String(t.label), category_slug: (t.category_slug as string | null) ?? null, keywords: (t.keywords as string[]) ?? [], tags: (t.tags as string[]) ?? [], enabled: Boolean(t.enabled) }))}
        categories={categories}
        accuracy={metrics.per_topic ?? {}}
        model={m ? { version: m.version, macro_f1: metrics.macro_f1 ?? null, n: Number(m.n_samples) } : null}
      />
    </SettingsAreaFrame>
  );
}
