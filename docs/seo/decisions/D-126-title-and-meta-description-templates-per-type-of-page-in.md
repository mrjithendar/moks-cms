## D-126 Title and meta description templates per type of page, in Appearance (owner plan P6, 2026-12-03)

- **What the plan asked.** Title and meta description templates for articles, news, projects and pages, and for
  topic (category), tag, author and search listings; variables for the title, site name, separator, category,
  author, page number and year, unknown variables failing validation; a post's own SEO title and meta description
  always winning; the settings in Appearance next to Titles and descriptions with a live `SearchPreview`; distinct
  titles for paginated listings.
- **Where.** Appearance → SEO & integrations → Title and description templates, under the draft and Publish model
  like every Appearance field. Stored in the site configuration document as `seo.templates.<type>.{title,description}`
  (`src/lib/site-config/schema.ts`); a stored document without them gets empty templates from the defaults, so no
  migration. One pure, isomorphic module, `src/lib/seo/title-templates.ts`, renders and validates; the public pages
  (`pageMeta()` in `src/lib/seo/metadata.ts`), the schema and the editor's previews all use it.
- **Syntax and variables.** The `{name}` syntax the footer's copyright line and report subjects already use:
  `{title}` (the page's own title), `{site}`, `{sep}`, `{category}`, `{author}`, `{page}`, `{year}`, and
  `{description}` (the page's own description) in description templates only. `{description}` is an addition to the
  plan's list: without it a description template could only replace every post's written description with a
  generic sentence, and a paginated listing's description could not keep its intro and add `{page}`. Each type has
  only the variables it can fill (`{page}` on topic, tag and author listings; `{category}` and `{author}` on articles
  and their own listings). An unknown variable, one the type does not have, a stray brace, or a title template
  without `{title}` (topic and author listings may use `{category}` / `{author}`; the one search page needs neither)
  is an error. The schema calls the same validator, so the editor shows it on the field at once, draft saves return
  it, and Publish refuses it.
- **Collapsing.** A template is split into parts at `{sep}` and at separators typed into it (`|`, `·`, `•`, `»`,
  `›`, `: `, `, `, and a dash or slash with spaces around it). A part whose variables are all empty (no topic, page 1)
  is left out with its words and the separator before it (the first part: the one after it); empty brackets and
  doubled spaces are tidied. `{page}` is "Page N" from page 2 and empty on page 1. `{year}` is the current year in the
  editorial time zone. `{sep}` always reads with a space on each side.
- **Precedence and the site name.** A post's or page's own SEO title wins and keeps the behaviour it had (the root
  layout's `| Site` while the whole title fits 60 characters); its own meta description wins over a description
  template. Otherwise a non-empty template gives the whole title as `title.absolute`, so Next's root `title.template`
  is not applied on top and the site name never appears twice; as with the root template, `{site}` is left out when
  the title would pass 60 characters. An empty template, or one that renders to nothing, gives exactly the title and
  description the page had before (`tests/title-templates.test.tsx` checks every type with no templates set).
- **Pagination.** Titles of page 2 onwards were already distinct ("Title (page 2)") and still are without a template.
  With a template, `{page}` does it; a template without `{page}` gets "(page N)" after `{title}`, so page 2 never
  shares page 1's title. Descriptions differ by page only where the description template uses `{page}`; without
  templates they are unchanged.
- **Not templated.** The Articles, News and Projects listings (`/blog`, `/news`, `/projects`) keep their search titles
  and descriptions from code (`collectionSeo` in `src/lib/pages/listings.ts`), which act as those pages' own SEO
  title, and their "(page N)" pages. The homepage keeps its Homepage title. Other routes (Hire me, Python practice,
  the user manual, the readers' sitemap) keep the root layout's `%s | Site`. Social cards keep their titles (the
  social title, else the SEO title, else the title); their description follows the meta description as before.
- **Open.** The post and page editors' search previews still show "title | Jithendar.com"; they do not apply the
  templates yet.
