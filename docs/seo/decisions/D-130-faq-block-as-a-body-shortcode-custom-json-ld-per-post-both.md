## D-130 FAQ block as a body shortcode, custom JSON-LD per post, both checked on the served page (owner plan P10, 2026-12-03)

- **What the plan asked.** An FAQ block in the editor (question and answer pairs) that renders as a visible,
  accessible section and emits FAQPage JSON-LD mirroring what the page shows; an optional per-post custom JSON-LD
  field in the SEO panel (valid JSON, allow-listed schema.org types, size-capped, serialised with `serializeJsonLd`,
  never able to override the article's own node); both in the post's insights (Structured data), the technical audit
  and the post-publish live check.
- **FAQ stored in the body, not in a post field.** A `:::faq{title="…"}` shortcode whose headings are the questions and
  whose blocks under each heading are its answer. `faqParts()` (`src/lib/mdx/faq.ts`) is the only rule for what is a
  question; `remarkShortcodes` renders those parts (a `<section>` with the title as H2 and each question as an H3 over
  its answer) and hands the same parts, after nested shortcodes are rendered, to `compileMdx`, which turns them into
  FAQPage (`src/lib/mdx/faq-markup.ts`, `faqPageLd()` in `src/lib/seo/jsonld.ts`). The page and the markup therefore
  come from one parse of one body, so they cannot disagree; a separate field would have needed its own rendering and
  could drift from the text around it. Answers are HTML limited to the tags Google shows (others unwrapped, site links
  made absolute). A question without an answer is shown but not marked up. On a members-only post the markup comes
  from the public preview the page renders, so a gated FAQ is not marked up. Pages (Admin → Pages) get FAQPage too.
- **Editor round trip is exact.** Like every shortcode, the block is a protected block in the visual editor: kept byte
  for byte (`tests/faq-custom-jsonld.test.tsx` checks parse → serialize and `fidelity()`). Its card opens a form
  (title, introduction, question/answer pairs) that writes the block's Markdown (`buildFaqSource`), with **Edit
  source** for anything the form cannot show. An answer with a nested container shortcode gets a longer outer fence.
- **Real headings, not `<details>`.** Questions are always visible headings: screen readers list and jump between
  them, they get ids and appear in the table of contents, and nothing marked up is hidden.
- **Custom JSON-LD.** `post.custom_json_ld` (migration 0056, nullable text) and the `customJsonLd` frontmatter /
  API field, checked by `src/lib/seo/custom-jsonld.ts`: valid JSON; one object, a list or a `@graph`; every top-level
  node's `@type` from HowTo, SoftwareSourceCode, SoftwareApplication, WebApplication, Course, LearningResource, Event,
  Dataset, VideoObject, Review, ClaimReview, Product, Book, ItemList, DefinedTermSet, Quiz (nested nodes may be any
  type, e.g. a Review's Person author); the page's own kinds (Article and its subtypes, CreativeWork, WebPage and
  subtypes such as FAQPage, WebSite, Organization, Person, BreadcrumbList) refused by name; no `@id` at any depth
  (relative ones resolved against the page) equal to the page URL, `#article`, `#faq`, the canonical URL, the
  site's `/#organization` and `/#website` or the author's `#person`; `@context` only at the top and only schema.org;
  only the keywords `@type`, `@id`, `@value`, `@language`, `@list` (no `@reverse`, `@included`, `@nest` or nested
  `@graph`, which could attach properties to the page's nodes). Caps: **16 KiB** (UTF-8) and 12 levels, technical
  limits that keep the page small (a long HowTo is a few KiB); not owner numbers. The article node now carries
  `@id` `<page>#article` so the rule has something to protect.
- **Where it is checked.** In the editor as you type; on save (`validate()` in `src/lib/posts.ts`: a "to fix" note on a
  draft, refused for publishing and in the strict API); when the page is rendered (an invalid value, e.g. under a later
  rule, adds nothing and the post stays on the site; the content schema accepts any string for that reason). Emitted
  as its own `<script type="application/ld+json" data-jsonld="custom">` through `serializeJsonLd`, after the page's
  own block, so the checks can tell it apart.
- **Checks.** `src/lib/seo/structured-data-checks.ts` reads a served page: FAQPage needs Questions with a name and an
  Answer with text, each question shown on the page and its answer's text after it in order (screen-reader-only notes
  the page adds, like "opens in a new tab", are ignored), one FAQPage per page; custom blocks follow the save rules.
  The technical audit reports `faq_schema` and `custom_schema` per crawled page; the post-publish live check adds
  `structured_data`, which also expects FAQPage to have as many questions as the post's visible FAQ blocks and the
  post's valid custom JSON-LD to be present (a stale page fails). The insights page lists FAQPage (questions marked
  up, unanswered ones, ones behind the members-only cut) and custom JSON-LD (types and size, or why it is left out).
- **Not claimed.** Since August 2023 Google shows FAQ rich results only for a few authoritative government and health
  sites; FAQPage stays valid structured data for other search engines and AI answers. Nothing here promises a rich
  result. Custom JSON-LD must describe what the post shows (Google's structured data guidelines); the rules stop it
  from overriding the site's nodes, not from describing something untrue.
