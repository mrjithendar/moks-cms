## D-134 Live SEO and readability analysis in the editor: one rule set, warn-only (owner plan P14, 2026-12-03)

- **What the plan asked.** A live SEO and readability panel in the post editor that reuses the post-publish audit's
  rules (one source of truth), an optional focus keyphrase stored on the post (title, SEO title, meta description, slug,
  first paragraph, a subheading; no keyword density), readability on the prose only, the other on-page checks, a
  pre-publish checklist in the publish dialog that warns and never blocks, and debounced analysis.
- **One rule set, two scopes.** The audit's checks moved from one function in `audit-article.ts` into pure rule
  functions in `src/lib/seo-intel/article-rules.ts` (no server-only imports). `audit-article.ts` stays the server entry
  (score, `node:crypto` content hash) and re-exports everything it exported before, so its callers did not change. Each
  rule has a scope: `audit` rules run after publishing and in the editor; the new `editor` rules (focus keyphrase,
  external links, sentence and paragraph length, subheading spacing, passive voice, reading ease) run only in the editor.
  **The server audit does not run them**: they would shift every stored audit score and the recommendations ranked by
  it, and the readability measures are English heuristics, not ranking signals. `tests/live-seo-analysis.test.ts`
  compares the refactored audit with a frozen copy of the old code on every fixture article and edge cases that trip
  each audit rule: identical output.
- **Readability.** The body is parsed with the site's remark setup (GFM, directives); code, inline code, HTML, MDX,
  directives, tables and images are left out. Flesch reading ease with the seo-agent's syllable rule; passive voice is a
  be/get + past participle heuristic (limits in `docs/seo/LIVE_ANALYSIS.md`). Thresholds: reading ease below 25 (the
  news desk's default minimum), more than 25% of sentences over 20 words, paragraphs over 150 words, more than 300 words
  without a subheading, more than 10% passive sentences. Constants in code, not settings: they are conventions for
  advice, not limits the owner sets.
- **Focus keyphrase.** `post.focus_keyphrase` (migration 0057, nullable text, at most 100 characters: a technical bound).
  Saved through the normal save path (`updatePost`/`createPost`: version check, revision, autosave), kept when a save
  omits it, not frontmatter, not a visible change (no cache purge or IndexNow), in the API as `focusKeyphrase`.
  Matching is case- and accent-insensitive, whole-word, hyphen- and slug-tolerant, with no stemming and no density.
- **Warn-only publish dialog.** Publish and Schedule now open a dialog listing the checks that need attention (it also
  replaces the browser confirm that asked before scheduling). *Publish anyway* always proceeds; the server's existing
  validation is unchanged and remains the only thing that refuses a publish. Update on a published post is unchanged.
- **Performance.** The analysis re-runs 500 ms after typing stops, in a browser idle callback, never on the keystroke;
  the module and its Markdown parser load on first use in their own chunk. About 15–25 ms for a 22 kB article. No web
  worker: not needed at that cost.
- **Not done.** The page editor has no panel (the plan names the post editor). The server audit could show the editor
  rules later as unscored notes if wanted.
