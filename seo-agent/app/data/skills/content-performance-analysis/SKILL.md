---
name: content-performance-analysis
description: Analyse how published articles perform with readers (traffic, engagement, conversions, freshness) and decide what to update, consolidate, promote or retire, from the analytics given. Use when content performance is reviewed or the editorial plan is informed by results.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.0.0"
  owner: editorial
  task-kinds: performance-analysis reporting planning
---

# Content performance analysis

## Purpose
Learn which articles serve readers and which do not, and turn that into editorial decisions: update, consolidate,
promote, leave alone or retire.

## Activation criteria
- Analytics for published articles were given (views, engaged time, scroll depth, returning readers, conversions).
- The editorial plan needs evidence from how past articles did.

## Required inputs
- Per article: page views and users, engagement (engaged time, scroll, bounce or engagement rate), entrances by
  channel, conversions or goals when tracked, publish and last-update dates.
- Search figures per article when given (seo-performance-analysis reads those in depth).

## Execution instructions
1. Group articles by type and age; compare each with its peers, not with the site's best article.
2. Separate reach (how many arrive) from value (what they do once there). High reach with low engagement points at
   intent mismatch or a weak opening; low reach with high engagement points at distribution or search visibility.
3. Check freshness: articles about versioned software older than the current release are update candidates first.
4. Look for overlap: several weak articles on one topic are a consolidation candidate.
5. Decide per article: update (what and why), consolidate (into which URL), promote (where), leave, or retire
   (redirect target).
6. Say what the results mean for future topics: formats and subjects that work, and ones to avoid.

## Constraints
- Use only the figures given; never invent benchmarks or fill gaps.
- Say when the numbers are too small, too new or affected by tracking problems to decide on.
- Retiring or redirecting is a recommendation for a person to decide, never an action.

## Expected output
A table-like list of articles with their key figures and the decision for each, then the lessons for the editorial
plan, each with its evidence. In the task's format when it gives one.

## Error and escalation conditions
- Tracking looks broken (zero or flat figures site-wide, a sudden step change): report it first; do not judge articles on it.
- An article with traffic has outdated or wrong instructions: flag it as urgent, before any other recommendation.
