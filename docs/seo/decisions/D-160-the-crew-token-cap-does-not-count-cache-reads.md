## D-160 The crew token cap does not count cache reads (2026-12-04)

- **Why.** Six of the last nine new_article_flow runs stopped at "crew token cap 300000 reached". In runs #21–#23
  (2026-12-04) the researcher alone used 223k–260k tokens over its 11 model calls, of which 180k–218k were cache
  reads: since the conversation cache (#290) each call re-reads the agent's own growing transcript from the cache. The
  cap counted those reads like fresh input, so it grew with the square of the transcript, not with the work. Runs #22
  and #23 stopped in the writer step: no technical review, no SEO editor, an empty meta description, and the
  Editorial Calendar item failed validation ("1 fact-check error · description: Too small"). Cost had already halved
  (researcher $0.44 → $0.18), so the cap no longer tracked spend either.
- **Decision.** The owner chose (2026-12-04) to leave cache reads out of the cap. `CREW_MAX_TOKENS_PER_RUN` is checked
  against `Usage.capped_tokens` = input + cache writes + output. The owner's value (300,000) is unchanged. Counted this
  way, run #21 (all four agents) used 117,562 and #22/#23 (stopped in the writer) 81,117 and 85,696.
- **What still counts every token.** `CrewRun.tokens`, the run history (`seo_flow_runs.tokens`), `seo_llm_usage`,
  `seo_crew_tokens_total` and the run cost. The crew span and the crew_finished log line also carry `capped_tokens`.
- **Not done.** The researcher still re-reads its transcript on every call; trimming the doc excerpts it keeps would
  lower every count and the cost. The news desk's per-draft cap (`max_tokens_per_draft`) uses the same CrewRun and
  now also leaves out cache reads.
