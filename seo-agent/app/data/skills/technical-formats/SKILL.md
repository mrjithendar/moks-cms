---
name: technical-formats
description: Write the parts engineers rely on most (architecture descriptions, practical runnable examples and troubleshooting sections), each shaped by the article's format rather than a fixed template. Use when a tutorial, architecture explanation, troubleshooting guide, deep dive, case study, benchmark or release analysis is written.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.0.0"
  owner: editorial
  task-kinds: architecture examples troubleshooting
---

# Technical formats

## Purpose
Give the reader the structure their format needs: how the system fits together, an example they can run, and the way
out when it fails. Choose only the parts that serve this article; never pad an article to fill a template.

## Activation criteria
- The run's format calls for architecture, examples or troubleshooting (run tags `task:architecture`,
  `task:examples`, `task:troubleshooting`).

## Required inputs
- The format guide, the brief's code examples and diagrams, the research and the lab's recordings.

## Execution instructions
1. Architecture descriptions: name each component and what it owns, then the request or data path in order, then the
   trade-offs (what it costs, what it limits, where it fails) and the alternatives a team would weigh. Describe a
   diagram the brief asks for in words that match it, so the text stands alone.
2. Practical examples: one realistic scenario kept through the article; minimal, complete code with the language on
   the fence, the versions it needs, and what to check afterwards. Prefer the brief's code examples. Show output only
   as the lab recorded it or a source printed it.
3. Troubleshooting: for each problem give the symptom the reader sees (the exact error text when a source has it), the
   likely cause, how to confirm it, the fix and how to prevent it. Order by how often or how badly it bites.
4. Validation: tell the reader how to know it worked (a command, a metric, a log line) and what "wrong" looks like.
5. Operations: where relevant, the monitoring, upgrade, rollback and cost considerations of running it for real.

## Constraints
- No fake terminal output, invented error messages or made-up benchmark tables.
- No step that a reader cannot run as written (missing prerequisite, placeholder without explanation).
- Sub-headings inside a section are H3; never repeat the same section scaffold for every topic.

## Expected output
Sections that let an engineer understand, run, verify and fix the subject, sized to what the research supports.

## Error and escalation conditions
- An example cannot be verified by the lab or a source: show the command, describe the expected state in prose and
  flag it for checking.
- The brief asks for a diagram the research cannot support: describe what is known and flag the rest.
