## D-163 A Search Console query an article of the site already answers is not a new-article idea (2026-12-04)

- **Why.** "Next.js vs Traefik" became a content idea because the ideas' Search Console signals (page-two queries:
  30+ impressions, average position 8–30) were grouped by query only, as demand "a dedicated article could move onto page
  one". The page Google showed for "next.js vs traefik" was /projects/nextjs-site-on-kubernetes, whose text explains
  Traefik and Next.js. The content-gap rule had the same blind spot: an article in the top 20 counted as "only loosely
  about" a query when its title and tags shared few words with it, whatever its body said. Topic validation (D-161,
  D-162) catches such topics later; this stops them being suggested at all.
- **Decision.**
  - `articleCoversQuery` (lib/seo-intel/rules.ts): every word of the query (stop words left out, a plural s either way,
    sentence dots trimmed) is in the article's title, search title, tags or body.
  - **Content ideas** (`signalData`): each page-two query carries the page with most of its impressions; a query whose
    page is a published article that covers it is left out of the strategist's signals. A query a page that is not an
    article ranks for (home, a tag page), or an article that does not cover it, stays.
  - **Content-gap rule**: a weak match (title and tags) is no longer a gap when the best page is an article in the top
    20 whose text covers the query. Such a query belongs to that article (the striking-distance rule, with its own
    thresholds). Beyond the top 20 it is still a gap.
- **Not changed.** Existing content ideas and recommendations (topic validation handles ideas already made); the
  keyword gaps view (clusters with no query in the top 15).
