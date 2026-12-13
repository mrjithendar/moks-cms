## Drafts cite the site's own articles with full URLs (2026-12-13)

- `seo-agent/app/flows/draft_topic.py` `check_document`: a source reference that is a site path ("/blog/x", how the
  research brief keeps the site's own articles) becomes `<site_url>/blog/x`. Before, the CMS refused the whole draft
  with "sources.0.url: Invalid URL" (an article's sources must be http(s) URLs).
- Tests: `seo-agent/tests/test_research_drafting.py` (a path source comes back as the site URL, and the draft passes).
- Manual steps: after the agent release, draft the topics that failed with this error again.
