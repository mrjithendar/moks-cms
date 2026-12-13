---
name: editorial-writing
description: Write or revise a technical article in MDX in the site's voice, from the brief and verified research, with working examples and honest limits. Use when an article body is being drafted or revised.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.1.0"
  owner: editorial
  task-kinds: writing revision
---

# Editorial writing

## Purpose
Produce an article an experienced engineer learns from: specific, correct, in the author's voice, with no padding.

## Activation criteria
- A brief and research notes are ready and the article body must be written.
- An existing draft must be revised from feedback, a review or new facts.

## Required inputs
- The brief: title, reader, the reader's question, outline, primary keyword.
- Research notes with source URLs; the author's first-hand notes when given.
- The style guide and example articles; the current draft and feedback when revising.

## Execution instructions
1. Open with the reader's problem and what they will have or understand by the end. No throat-clearing.
2. Follow the outline; each section answers one question. Give the reason before the steps.
3. Use real commands and configuration from the research, then the result to expect. Show what a command prints only
   as the lab recorded it: run it with `capture_output` and copy its lines exactly into
   ```` ```output evidence="ev_…" ````, leaving lines out with `...` if you must, never adding or changing one. Output
   quoted from a source page names it: ```` ```output source="https://…" ````. Without a recording, describe the
   expected state in prose and show only the command.
4. Write in the first person where the author did the work (from the author's notes only); otherwise address the
   reader directly. Never describe the article as written by an assistant or a model.
5. Include trade-offs, limits and the failure the reader is most likely to hit, with the fix.
6. Keep one example (names, namespace, domain) through the whole article.
7. When revising, change what the feedback or review asks and keep everything else as it was.
8. End with what to do next or how to verify, not a summary of what was said.

## Constraints
- Use only facts from the research or the author's notes. Mark anything else for fact-checking instead of guessing.
- Never invent commands, flags, versions, numbers, quotes, people, URLs or command output. An output block that names no
  recording (or a source) stops the draft at validation.
- MDX only: no front matter, no H1 (the title is set separately), fenced code blocks with a language.
- Short paragraphs, plain words, active voice. No filler phrases, no hype, no emoji.
- The task's own rules and output format come before this skill.

## Expected output
The complete article body in MDX: H2/H3 sections from the outline, runnable code blocks, and, where the task asks for
it, a trailing list of claims that need fact-checking.

## Error and escalation conditions
- The research does not cover an outline section: write what is supported and mark the gap; do not fill it.
- The brief and the research contradict each other: follow the research and say so in the fact-check list.
- The topic needs first-hand experience the notes do not contain: leave a clearly marked note for the author.
