# Live SEO and readability analysis in the editor (D-134)

The post editor's **SEO & readability** panel checks the post while it is written, and **Publish** / **Schedule** show
the same checks as a pre-publish checklist. Everything is advice: problems warn, they never block saving or publishing
(only the existing validation in `src/lib/posts.ts` can refuse a publish, as before).

## One set of rules

| File | What it holds |
|---|---|
| `src/lib/seo-intel/article-rules.ts` | Every check as a pure function over an *article input* (`AuditInput`: title, SEO title and description, slug, body Markdown, cover, dates, noindex, canonical, focus keyphrase). No I/O, no server-only imports. `ARTICLE_RULES` lists them in order, each with a scope. |
| `src/lib/seo-intel/audit-article.ts` | The post-publish content audit (server): runs the `audit` scope, adds the score and the content hash (`node:crypto`). Its output is unchanged by the move. |
| `src/lib/seo-intel/prose.ts` | Prose extraction and the readability measures (pure). |
| `src/lib/seo-intel/live-analysis.ts` | The editor's checklist: runs every rule (`editor` scope = audit rules + editor rules) and labels the results. |
| `src/components/admin/editor/useLiveAnalysis.ts`, `SeoAnalysis.tsx` | The debounced hook, the sidebar panel and the publish dialog. |

**Scopes.** `audit` rules run after publishing (Content audit, Recommendations, the article panel) and in the editor.
`editor` rules (focus keyphrase, external links, readability) run only in the editor: adding them to the server audit
would change every stored audit score and the recommendations built on it, and the readability measures are English
heuristics. `tests/live-seo-analysis.test.ts` runs the refactored audit beside a frozen copy of the code before the
refactor (`tests/fixtures/audit/audit-article-before-d134.ts`) over every fixture article and edge cases that trip each
audit rule, and expects identical results (findings, order, score, hash, headings, links, images).

**Adding a check.** Write a rule in `article-rules.ts`, add it to `ARTICLE_RULES` where its findings should be listed,
choose its scope, and give it a label in `live-analysis.ts` (`add(…)`; findings without a label are listed under
"More from the content audit").

## The checks

| Group | Check (`check` id) | Problem when | Threshold source |
|---|---|---|---|
| Focus keyphrase | title, SEO title, meta description, URL slug, first paragraph, a subheading (`keyphrase_*`) | the keyphrase is not there (slug: a suggestion only, since renaming a published URL adds a redirect) | — |
| SEO | Search title length (`title_length`) | SEO title (or the title) over 60 or under 20 characters | existing audit |
| SEO | Meta description length (`meta_description`, a suggestion) | under 70 or over 160 characters | existing audit / site crawl |
| SEO | One H1 (`h1_in_body`) | the body has an H1 (the title is the page's H1) | existing audit |
| SEO | Heading order (`heading_skip`, a suggestion) | a level is skipped (H2 → H4) | existing audit |
| SEO | Image alt text (`alt_text`) | an image or the cover has no alt text | existing audit |
| SEO | Internal links (`internal_links`) | none | existing audit |
| SEO | External links (`external_links`, a suggestion) | none | new |
| SEO | Cover image (`structured_data`, a suggestion) | none | existing audit |
| Readability | Reading ease (`reading_ease`) | Flesch reading ease below 25 | the news desk's default minimum (`seo-agent/app/news/config.py`) |
| Readability | Sentence length (`sentence_length`) | more than 25% of sentences longer than 20 words | conventional |
| Readability | Paragraph length (`paragraph_length`) | a paragraph longer than 150 words | conventional |
| Readability | Subheading spacing (`subheading_spacing`) | more than 300 words of prose without a subheading (also before the first one) | conventional |
| Readability | Passive voice (`passive_voice`) | more than 10% of sentences look passive | conventional |

The other audit findings (a tutorial without code, outdated versions, freshness, noindex, canonical elsewhere, a long
article without H2 sections) are listed as the audit words them. Broken internal links and the search-intent checks
need server data (the site's paths, Search Console queries) and stay in the post-publish audit.

All thresholds are constants in code (`READABILITY` in `prose.ts`, the audit's in `article-rules.ts`), not settings.

## Focus keyphrase

Optional, stored on the post (`post.focus_keyphrase`, migration 0057, at most 100 characters), saved like every other
field (version check, revision, autosave), returned by the API as `focusKeyphrase`. Readers never see it; it is not
frontmatter. Matching (`containsKeyphrase`): case- and accent-insensitive, whole words only, punctuation and hyphens
read as spaces, and the slug form of the keyphrase is tried too, so "Kubernetes ingress" matches "kubernetes-ingress",
"Kubernetes-Ingress:" and "Next.js" matches the slug `nextjs`. No stemming ("ingresses" does not match "ingress") and
**no density score**: the analysis never counts how often the phrase appears.

## Prose extraction

The body is parsed with the site's remark setup (`parseMarkdown` in `changeset.ts`: GFM, directives). Kept: headings,
paragraphs, paragraphs inside list items and block quotes. Left out: fenced and inline code, raw HTML, MDX JSX and
expressions, directives (callouts, figures, galleries, embeds, buttons…), tables, images, link and footnote
definitions. The first paragraph for the keyphrase check is the first kept paragraph.

## Readability measures

- **Words**: runs of letters and digits; `don't`, `server-side`, `Node.js` and `1.30` count as one word.
- **Sentences**: a paragraph is split after `.`, `!`, `?` or `…` (and closing quotes) when a capital letter or digit
  follows; common abbreviations (e.g., i.e., etc., vs., Dr., Fig., No. …) do not end a sentence. Each list item is at
  least one sentence.
- **Syllables**: groups of vowels (a, e, i, o, u, y); a final silent "e" does not count except in "-le" and "-ee"; at
  least one per word; a number counts as one. The same rule as the seo-agent's news readability (`text.py`).
- **Flesch reading ease** = 206.835 − 1.015 × (words ÷ sentences) − 84.6 × (syllables ÷ words), rounded to one
  decimal. Bands (Flesch): 90+ very easy, 80 easy, 70 fairly easy, 60 plain English, 50 fairly difficult, 30 difficult,
  below 30 very difficult. Designed for English; technical prose usually scores 30–60.
- **Passive voice**: a sentence is passive when a form of *be* or *get* (am, is, are, was, were, be, been, being, get,
  gets, got, gotten, getting), up to two adverbs, then a past participle follow each other: a word ending in *-ed* (not
  *indeed*, *need*, *speed* and a few others) or one of about 100 common irregular participles (built, written, run, set…).
  **Limits**: participles used as adjectives count ("is interested", "are based on"); irregular participles not in the
  list are missed; passives without *be/get* ("had it deployed") are missed; English only.

## Performance

The panel re-runs 500 ms after the last change (`ANALYSIS_DEBOUNCE_MS`, a UI constant), in the browser's next idle
moment (`requestIdleCallback`, `setTimeout` where missing), never on the keystroke itself. The analysis module and its
Markdown parser load on first use in their own chunk. A 22 kB article takes about 15–25 ms on a laptop. The publish
dialog analyses what the editor holds at the moment it opens.
