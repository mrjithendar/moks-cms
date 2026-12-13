## D-152 A research gate before writing; confirmed, reported and unconfirmed claims; keyword checks and a clean slug (2026-12-04)

- **Why.** The brief asks that article generation:
  - verify important claims against independent sources and tell confirmed facts from allegations and speculation;
  - never publish unverified breaking news, never copy sources;
  - optimise for the planned keywords;
  - and, when research is insufficient, flag the article rather than generate unsupported claims.
  Until now the Editorial crew always went on to write; the reviewer only flagged unsourced claims afterwards.
- **Decision.**
  - **Research gate.** A CrewAI guardrail on the Editorial crew's research task (`app/crews/research_gate.py`)
    checks two things before the writer starts:
    - the notes are not empty;
    - enough independent sources were read. These are distinct hosts of the fetched official pages, plus, for
      time-sensitive news, the distinct publishers in the brief's sources.

    The minimums are the owner's (setting `editorial_research`, Settings → Editorial calendar → Research checks,
    sent in the brief as `researchRules`). Empty means no minimum for evergreen articles, as before, and at least one
    source for news. First-hand articles (author notes) and revisions are exempt. A failed check gives the researcher
    one more try with the reason (`GATE_RETRIES`). If it still fails, the crew stops before writing and
    new_article_flow reports `Research insufficient: …`. The web app shows that as `research_failed` with the reason,
    and Generate again retries.
  - **Claims.** Code-owned rules, added to every saved prompt version:
    - the researcher tags each fact [confirmed] (official source or two independent sources), [reported] (one secondary
      source) or [unconfirmed], with source dates;
    - the writer states confirmed facts, attributes reported ones, leaves out or marks unconfirmed ones, keeps analysis
      recognisably its own and never copies a source's wording.
  - **Validator.** Warns when the planned primary keyword is in neither title nor meta description, or not in the text.
  - **Handoff.** A never-published draft takes a clean slug from its final title (no random suffix). If that slug is
    taken, the old one stays.
- **Not done.** An automatic check that the text does not copy a source: the web app does not hold the fetched pages.
  The writer rule and the reviewer stand in for it.
