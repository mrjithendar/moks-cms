## D-389 Originality score and source copying (KAN-171, 2026-12-16)

- **Why.** Originality was judged only by the Editorial Quality Reviewer's opinion (the `originality` editorial check)
  and by TF-IDF similarity to other posts (`duplicate_content`). Neither saw a paragraph lifted word for word from a
  research source, and a generic, filler-heavy article could pass both.
- **Shingles.** `src/lib/editorial/quality/shingles.ts` and `seo-agent/app/flows/shingles.py` (same rules, one shared
  fixture `seo-agent/tests/fixtures/shingles.json`): 5-word shingles per paragraph of prose, at most 20,000 per text.
  Code (fenced, inline, `<pre>`), block quotes (`>` and `<blockquote>`), quoted spans (“…”, "…" up to 600
  characters), headings, tables, import/export lines, link targets, images and tags are left out, so quoting a source
  with its name and showing code are never copying.
- **Source copying (blocker).** New mandatory check `source_copying` (content), in `CRITICAL_CHECKS`: it blocks
  approval even with the quality gate off. It fails when a paragraph of 20 words or more has 60% or more of its
  shingles in one research source, or when 15% or more of the whole article's shingles are in one source. The sources
  are the research excerpts and the quoted evidence on record (`claimContext.evidence`, kinds `research` and
  `excerpt`, grouped by URL). With no source text on record the check is `skipped`: nothing is guessed.
- **Originality score (warning).** New advisory check `originality_score`, 0–100, weighted from five parts: wording
  found in one research source (30%), in one published post (20%, the closest by containment, from the same corpus
  read as `duplicate_content`), boilerplate per 100 words (20%: the writer's own generic introductions and filler
  phrases from `writing.py`, a test keeps the two lists equal), repeated paragraphs (15%) and the article's own
  contributions (15%: Lab blocks that passed, author notes or approved experiences, infographics or diagrams). A part
  with nothing to compare (no research text, no published posts) is left out and the others are weighted up. Below the
  minimum, or with a generic introduction, the check is a warning; it never blocks. The score, its parts and the
  closest post are stored in the check's evidence in the quality run (`seo_quality_checks.evidence`), so the Calendar
  item's quality report shows it.
- **Editor finding "Generic wording" (`generic_content`).** An editor-scope article rule (D-134) reports a stock
  introduction, or two or more filler phrases at one or more per 100 words of prose (quotes and code left out), using
  the same lists as the score. It is a warning and runs in the editor only, so the post-publish audit and stored audit
  scores are unchanged. This is what regression case writing-quality-10 asserts.
- **Warning, not blocker, for generic writing: by design.** KAN-171's acceptance criteria: "Generic intro flagged" and
  "below threshold is a warning, copying a source above X% is a blocker". Generic filler lowers the score (an advisory
  check) and sends the writer back once; only copying a research source blocks approval. Regression cases
  writing-quality-10 and -14 say so in their `note`.
- **Writer.** `writing_issues()` gets the research sources (`source_texts(research)`) and sends the writer back once
  with a `copied` issue (group `originality`, editor note "writing:copied") quoting the paragraph, before the draft is
  saved. Paragraphs already in the exempt text (the author's own notes and experiences) are not copying.
- **Settings.** Admin → Settings → Quality review → Originality: minimum score (default 60, empty for none), share of
  the article from one source (default 15%), share of a paragraph from one source (default 60%). Stored in the
  existing `editorial_quality` setting; older saved settings get the defaults.
- **Versions.** `QUALITY_VERSION` is `quality-v3`; both checks have `since: "quality-v3"`, so runs made before this
  change are not judged on them (D-180).
- **Baseline.** `npx tsx scripts/originality-baseline.ts` scores every published article against the others in one
  read-only transaction and writes report.json and report.md locally (distribution, how many are below the minimum,
  posts that share 30% or more of their wording). Contributions and research are not on record for published posts,
  so those parts are left out there.
- **Deterministic, no model, no migration.** Thresholds are numbers in a setting; the score is arithmetic on word
  sets. No LLM call and no new table.
- **Rollback.** Revert the pull request. Runs made under quality-v3 keep their stored checks as history; new runs go
  back to quality-v2 without the two checks; the saved `originality` key in the setting is ignored by the older code.
- **Risks.** A heavily paraphrased copy below 60% of a paragraph's shingles is not caught; the share thresholds are
  conservative starting points to be tuned from the baseline. Research excerpts are short, so the article-level share
  mostly catches long copied passages.
