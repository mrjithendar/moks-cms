## D-360 AI citations per article in the Calendar's Results (Phase 14, 2026-12-16)

- **Why.** Phase 14 asks for AI citation monitoring tied to editorial actions, inside the Calendar, without new spend
  and without reacting to noise.
- **Already in place.** The weekly AI visibility job (docs/seo/AI_VISIBILITY.md) stores each answer's cited URLs on
  this site (`seo_ai_answers.cited_urls`). The AI visibility page reports per prompt and assistant, not per article.
- **What changed.**
  1. `src/lib/seo-intel/ai-citations.ts`: cited URLs are matched to articles by path (`seo_url_map.path`; host, query,
     fragment and trailing slash ignored, so http, www and tracking links count). Per article over the last 56 days:
     the answers that cited it, the answers of the prompt and assistant pairs that ever cited it, the prompts, the
     assistants and the last day cited. Answers with an error, including "no AI Overview" days, are not answers.
  2. Lost citation (minimum sample): a prompt and assistant pair that cited the article in at least two earlier answers
     and in neither of its latest two. Shown as "Check freshness" with the prompt and the last day cited.
  3. Calendar → Results: one line per article under its title; the CSV export gains `ai_cited_answers`, `ai_answers`
     and `ai_citations_lost`.
- **Not done.** No new request, prompt or provider. Gemini's grounding links are Google redirects, so its citations
  count for the site on the AI visibility page but cannot be matched to an article.
- **Rollback.** Revert the commit; nothing is stored.
