## Source credibility scores, and evidence checks that fail closed (D-379, KAN-172, 2026-12-16)

- Every source a research brief cites now has a credibility score from 0 to 100 (kind of source, about the product,
  right version, recent, read by the researcher, other sites agree), stored with the points each factor gave and
  shown under Research → Source credibility, weakest first.
- In an AI draft, a claim backed only by sources below the minimum (Research checks, default 60) is unsupported and
  blocks approval until a better source is cited or a person accepts it. Briefs from before scoring are not gated.
- A claim the research sent with no evidence record is never verified, and an evidence check that could not run on
  an AI draft now blocks approval with the quality gate off instead of letting the article through.
- No migration. Rollback: revert the PR.
