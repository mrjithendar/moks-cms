---
name: technical-accuracy
description: Keep every technical statement true to its evidence, synthesize research into claims a reader can check, state conclusions only as strong as their sources, and mark what is unverified instead of guessing. Use when an article is written, revised or reviewed.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.0.0"
  owner: editorial
  task-kinds: writing revision fact-check quality-review
---

# Technical accuracy

## Purpose
A reader acts on what the article says: runs the command, picks the tool, changes production. Every claim must be
true, current and traceable to the research, the author's notes or the lab.

## Activation criteria
- An article body is written, revised or reviewed for a technical audience (AI engineering, cloud, Kubernetes,
  DevOps, SRE, platform engineering, infrastructure as code, observability, software engineering).

## Required inputs
- Verified research facts with their source URLs; the author's first-hand notes when given; lab recordings.

## Execution instructions
1. Research synthesis: group the facts by the question each answers, reconcile sources that disagree (say which one
   is newer or primary), and write one claim per fact in your own words. Never stitch source sentences together.
2. Name versions, defaults and the date or release a behaviour applies to whenever the source gives them.
3. Prefer primary sources (official docs, release notes, the project's repository, the standard) over posts about them.
4. Evidence-backed conclusions: a recommendation follows from the facts shown and says when it does not apply. Use
   "in my tests" only for the author's notes or the lab; use "the docs say" for documentation.
5. Separate what is measured from what is expected. A number appears only when a source, the notes or the lab gives
   it, with its unit and conditions.
6. When something cannot be confirmed, keep it out of the text and list it as a claim that needs fact-checking.

## Constraints
- Never invent benchmarks, latencies, costs, percentages, adoption figures, customer or production usage, quotes,
  versions, flags, APIs or command output.
- No personal experience unless it is in the author's notes or the lab recorded it.
- No absolute claims ("always", "never", "the best") without a source that supports the absolute.

## Expected output
Text whose every factual sentence maps to a source, the notes or a lab recording, plus the list of claims that still
need checking.

## Error and escalation conditions
- Sources conflict and neither is clearly authoritative: present both, attributed, and flag the claim.
- The research is thin for a section: write less and flag the gap rather than filling it from memory.
