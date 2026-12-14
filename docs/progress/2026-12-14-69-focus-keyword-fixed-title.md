## Focus keyword with a person's title (D-298, 2026-12-14)

- seo-agent `app/flows/draft_topic.py`: `writer_input` adds a note to use the target keyword word for word in the
  first paragraph when a fixed title lacks it; `check_document` falls back to a brief keyword found in the text, with an
  editor note (`switched_keyword_flag`); `keyword_in` helper.
- Tests: `seo-agent/tests/test_research_drafting.py` (two new tests).
- After release: regenerate the BuildKit draft (calendar a3ca1c5b).
