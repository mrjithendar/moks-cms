# Content writing quality (Phase 08, D-346)

How draft_topic_flow decides an article's shape, what it checks before saving, and how the checks were evaluated.

## Formats

Ten formats, the same keys in `seo-agent/app/flows/writing.py` and `src/lib/editorial/writing.ts`:

| Key | Label | Parts it asks for |
|---|---|---|
| tutorial | Technical tutorial | problem, prerequisites, implementation, examples, outcomes, validation, mistakes, references |
| architecture | Architecture explanation | problem, why, architecture, implementation, operations, limitations, alternatives, references |
| troubleshooting | Troubleshooting guide | problem, why, validation, implementation, mistakes, operations, references |
| comparison | Product comparison | problem, alternatives, operations, limitations, references |
| case_study | Engineering case study | problem, architecture, implementation, outcomes, limitations, mistakes, references |
| news_analysis | News analysis | problem, why, operations, limitations, references |
| deep_dive | Technical deep dive (default) | problem, why, architecture, implementation, examples, limitations, alternatives, references |
| benchmark | Benchmark report | problem, prerequisites, implementation, validation, limitations, references |
| opinion | Opinion article | problem, why, alternatives, limitations, references |
| release | Release analysis | problem, why, prerequisites, operations, mistakes, references |

The code is the source of truth for the parts and guides; this table is a summary. An editor sets the format on the
item's Brief; otherwise it is inferred from the brief without a model.

## Checks before a draft is saved

`writing_issues` (no model, deterministic):

| Group | Code | Sent back to the writer when an attempt is left |
|---|---|---|
| evidence | first_person, number, production | always |
| seo | stuffing | always |
| style | generic_intro | always |
| style | filler, closing, repeated | when there are 4 or more style hits |
| style | headings | never (a warning only) |

Whatever is not sent back, and everything on the last attempt, becomes a warning flag `writing:<code>`. The person's
own text (their current draft) is never flagged. Metadata (title, SEO title, meta description, slug, excerpt, keywords,
sources) keeps its existing checks in `validateNewArticle`; command output keeps the lab provenance check (D-202).

## Evaluation (2026-12-15)

Corpus: the 136 published articles in the jithendar.com repository (human-written), run through `writing_issues` with
the article itself as its support text (so only wording, structure and SEO are measured) and no author notes. No model
was called; cost $0.

| Measure | Result |
|---|---|
| Articles with a wording, structure or SEO issue (false positives on human text) | 1 of 136 (a sentence repeated twice) |
| Articles with keyword stuffing at their own focus keyword | 0 |
| Articles with first-hand experience and no author notes | 59 of 136 (expected: these need the author's notes) |
| Inferred formats | deep_dive 99, news_analysis 8, tutorial 7, architecture 5, case_study 5, troubleshooting 4, comparison 4, benchmark 2, release 2 |

Not measured: the quality of generated articles. That needs live drafts. Suggested human review for the first ten
drafts after release, each scored pass/fail by an editor on: answers the reader's problem in the first paragraph;
matches its format's parts where relevant; every number and production claim traceable to a source or recording; no
invented experience or output; no filler or marketing wording; metadata accurate; sections rewrite keeps other edits.

## Rewrite sections

See D-346 and the user guide (Editorial calendar → Rewrite sections). The splice is in `src/lib/editorial/sections.ts`
and is tested in `tests/editorial-sections.test.ts`; the flow side in `seo-agent/tests/test_section_rewrite.py`.
