## D-204 Gap check: the researcher sources the writer's unsupported claims before a draft is saved (2026-12-13, KAN-53)

- **Problem.** A draft is written only from its research brief's verified facts, so a brief thinner than the article
  leaves the writer with claims it cannot support. The Terraform draft (run 12487928) rested on 13 facts and came back
  with most of its technical claims flagged and its HashiCorp documentation links unsourced. Those pages are on the
  docs allowlist; the researcher had simply not read them.
- **Decision.**
  - After the first write, if the writer listed `unsupported` items (D-203), draft_topic_flow runs one **gap check**
    (`gap_research` step, `app/flows/gap_research.py`): the Editorial Researcher (the same spec as research, with the
    owner's output limit, source minimum rule and web search switch) gets those claims as `questions` (at most 10) and
    the brief's sources, with notes saying to check each claim against official documentation, return the sourced
    ones as facts worded as the source says, and leave the rest as open questions.
  - Sourced facts not already in the brief are added (claim ids `gc…`, new source ids `g…`, note "Added by the gap
    check (D-204)"); open questions go to the brief's gaps; the brief's limits hold. The result is stored with
    `POST /editorial/research` under the draft run's id, so it is a **new brief of the item** (history keeps the
    first) and the web app applies the same attribution and source-minimum rules. `searchData.gapCheck` records
    `{from, added}`.
  - The writer then writes once more from the new brief, and the draft's `research_id` is the new brief. That rewrite
    is not one of the MAX_ATTEMPTS (2) problem retries.
  - The check runs once per run. When the researcher fails, sources nothing, or the new brief is not stored as
    complete, the first draft goes on unchanged with its claims flagged.
- **Cost.** One researcher call and one writer call more, only for drafts with unsupported claims.
- **Not in this change.** The research source minimum stays the owner's setting (KAN-54).
