import Link from "next/link";
import { getCategories } from "@/lib/categories";
import { articlesInCategory } from "@/lib/content";
import { topicCountLabel } from "@/lib/topic-count";
import { toneFor } from "./categoryStyle";
import { ArrowRight, CategoryIcon } from "./icons";

/**
 * Topic navigation: compact rows on phones (tighter from D-333), cards with the intro from sm up ("cards"), or compact rows
 * everywhere ("compact"). `only` limits and orders the topics (empty = all).
 */
export async function TopicGrid({ only = [], layout = "cards" }: { only?: string[]; layout?: "cards" | "compact" } = {}) {
  const all = await getCategories();
  const cats = only.length ? only.map((slug) => all.find((c) => c.slug === slug)).filter((c): c is (typeof all)[number] => !!c) : all;
  const compact = layout === "compact";
  const counts = await Promise.all(cats.map(async (c) => (await articlesInCategory(c.slug)).length));
  return (
    <ul className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-2 sm:gap-3 lg:grid-cols-4 lg:gap-4">
      {cats.map((c, i) => {
        const count = counts[i] ?? 0;
        return (
          <li key={c.slug}>
            <Link
              href={`/category/${c.slug}`}
              className={`group flex h-full min-h-12 items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 transition-colors sm:gap-4 sm:p-4 hover:border-line-strong hover:bg-surface-muted ${compact ? "" : "sm:flex-col sm:items-start sm:gap-0 sm:p-5"}`}
            >
              <span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset sm:h-10 sm:w-10 ${toneFor(c.tone)}`}>
                <CategoryIcon name={c.icon} className="h-4 w-4 sm:h-5 sm:w-5" />
              </span>
              <span className={`min-w-0 flex-1 ${compact ? "" : "sm:mt-4 sm:flex sm:w-full sm:flex-col"}`}>
                <span className="block font-semibold leading-snug text-fg">{c.label}</span>
                {!compact && <span className="mt-2 hidden flex-1 text-sm leading-6 text-fg-muted sm:line-clamp-3">{c.intro}</span>}
                <span className={`block text-sm text-fg-subtle ${compact ? "sm:mt-1" : "sm:mt-4"}`}>
                  {topicCountLabel(count)}
                </span>
              </span>
              <ArrowRight className={`h-4 w-4 shrink-0 text-fg-subtle transition-colors group-hover:text-accent-text ${compact ? "" : "sm:hidden"}`} />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
