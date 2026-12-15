import type { Metadata } from "next";
import Link from "next/link";
import { Container } from "@/components/Container";
import { buttonClass } from "@/components/ui/form";
import { getCategories } from "@/lib/categories";
import { getPublishedContent } from "@/lib/content";

// Next.js adds its own noindex to every 404; this replaces the layout's "index, follow" so the page does not carry both.
export const metadata: Metadata = { title: "Page not found", robots: { index: false, follow: true } };

/** The 404 page: a way back (home, search), then the newest posts and the topics (D-333), so a dead link still leads somewhere. */
export default async function NotFound() {
  const [recent, topics] = await Promise.all([
    getPublishedContent().then((a) => a.slice(0, 5)).catch(() => []),
    getCategories().catch(() => []),
  ]);
  return (
    <Container narrow className="py-12 sm:py-20">
      <div className="text-center">
        <p className="font-mono text-sm font-semibold text-accent-text">404</p>
        <h1 className="mt-3 text-title font-bold text-fg">Page not found</h1>
        <p className="mx-auto mt-4 max-w-md text-lg leading-relaxed text-fg-muted">The page you are looking for does not exist or has moved.</p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Link href="/" className={buttonClass("primary")}>
            Go to the homepage
          </Link>
          <Link href="/search" className={buttonClass("secondary")}>
            Search the site
          </Link>
        </div>
      </div>
      {recent.length > 0 && (
        <section aria-labelledby="nf-recent" className="mt-12 border-t border-line pt-8">
          <h2 id="nf-recent" className="text-lg font-semibold text-fg">
            Recent posts
          </h2>
          <ul className="mt-3 divide-y divide-line">
            {recent.map((a) => (
              <li key={a.path}>
                <Link href={a.path} className="block py-3 text-[0.9375rem] font-medium leading-snug text-fg hover:underline">
                  {a.frontmatter.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {topics.length > 0 && (
        <section aria-labelledby="nf-topics" className="mt-8">
          <h2 id="nf-topics" className="text-lg font-semibold text-fg">
            Topics
          </h2>
          <ul className="mt-3 flex flex-wrap gap-2">
            {topics.map((c) => (
              <li key={c.slug}>
                <Link
                  href={`/category/${c.slug}`}
                  className="inline-flex min-h-10 items-center rounded-full border border-line bg-surface px-3.5 text-sm text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
                >
                  {c.label}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Container>
  );
}
