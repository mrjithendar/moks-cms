---
name: content-quality-review
description: Review a finished draft as the last editorial gate; does it answer the brief, is it accurate, complete, clear and in the site's voice, and is it ready to schedule. Use when a draft is reviewed before it is scheduled or published.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.0.0"
  owner: editorial
  task-kinds: quality-review revision
  requires: fact-checking
---

# Content quality review

## Purpose
Decide whether a draft is good enough to put the author's name on, and if not, exactly what must change.

## Activation criteria
- A draft is complete and waits for review before it is scheduled.
- A revised draft returns after an earlier review.

## Required inputs
- The draft (MDX), its brief and the research notes.
- The fact-check results (fact-checking), and lab results when the lab ran.
- The style guide.

## Execution instructions
1. Brief: does the draft answer the reader's question promised by the title and the brief? Is anything promised missing?
2. Accuracy: take the fact-check results; any error-severity flag blocks the draft.
3. Completeness: prerequisites stated, steps the reader needs not skipped, verification and the common failure covered.
4. Clarity: the reason before the steps, one idea per paragraph, terms defined at first use, code that matches the prose.
5. Voice: first person only where the author did the work; no hype, filler or wording that sounds machine-written; no
   mention of an assistant or a model writing it.
6. Originality: it adds something a reader cannot get from the official docs (experience, trade-offs, a worked example).
7. Mechanics: MDX renders (closed code fences, no H1, valid components), links and images in place.
8. Decide: ready, revise (with the list), or reject (with the reason).

## Constraints
- Review what is on the page against the brief and the sources; do not rewrite the article yourself unless the task
  asks for edits.
- Each problem names its location (section and sentence) and a concrete fix.
- Do not pass a draft with an unresolved error-severity fact-check flag.

## Expected output
Decision (ready, revise, reject); blocking problems; non-blocking improvements; a short summary of what is good and
must be kept. In the task's format when it gives one.

## Error and escalation conditions
- Fact-check results are missing: the draft cannot be marked ready; say so.
- The draft answers a different question than the brief: reject, with which question it should answer.
- The draft contains material that looks copied from a source: reject and quote the passage.
