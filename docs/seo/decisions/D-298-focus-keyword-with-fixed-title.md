## D-298 With a person's title, the writer puts the target keyword in the opening; a brief keyword the text uses can stand in (2026-12-14)

- **Context.** The BuildKit draft (calendar a3ca1c5b, run e2b9fde2) failed twice with “focus_keyword: “test multi-arch
  docker image locally” appears in neither the title nor the article”. Its title is the person's own (D-280) and says
  “Testing a multi-arch container image locally”, so the writer can no longer change the title to carry the keyword,
  and nothing told it the keyword had to appear word for word in the article.
- **Decision.**
  - When the title is fixed and does not contain the brief's target keyword, the writer's notes say to write the
    keyword word for word in the article's first paragraph (`writer_input`, `seo-agent/app/flows/draft_topic.py`).
  - If the writer's focus keyword is still in neither the title nor the article, but another of the brief's own
    keywords (`targetKeyword`, `primaryKeyword`, `secondaryKeywords`) is, that keyword becomes the focus keyword and an
    editor note on the draft says which keyword was replaced and by which (`check_document`). The writer's own
    secondary keywords do not count: only keywords from the topic.
  - With no keyword of the brief in the text, the draft still fails as before.
- **Not changed.** The match stays word for word (case ignored); no stemming or synonyms.
