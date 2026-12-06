---
name: internal-linking
description: Choose internal links between site articles that help the reader and the site's topic clusters; descriptive anchors, existing paths only, no over-linking. Use when writing, revising or auditing an article's links.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.0.0"
  owner: seo
  task-kinds: internal-linking writing revision seo
  requires: seo-content-optimization
---

# Internal linking

## Purpose
Connect each article to the site's related articles so readers find the prerequisite or the next step, and search
engines see which pages belong to one topic.

## Activation criteria
- An article is being written or revised and related site articles were given.
- An existing article is audited for missing, broken or weak internal links.

## Required inputs
- The article (or its outline) and its primary keyword.
- The list of site articles with their paths and titles, or the internal-link suggestions the task gives.

## Execution instructions
1. Find the places a reader needs more: a prerequisite they may lack, a concept explained in depth elsewhere, the
   natural next task.
2. Link to the most specific article for that need, by its exact path from the list.
3. Anchor text says what the target is about ("rotate cert-manager certificates"), never "here" or a bare URL. Vary
   anchors; do not use the target's exact title every time.
4. Link a target once per article, at its first useful mention.
5. Add a link from the cluster's main (pillar) article when the task allows edits there.
6. Aim for a few links that each earn their place; a short article needs fewer.

## Constraints
- Only paths that appear in the given list. Never invent or guess a path.
- Never link to drafts, admin pages or the article itself.
- Do not use this article's own primary keyword as anchor text pointing to another page (it competes with itself).
- Links go in the prose where they help, not in a "related posts" block unless the task asks for one.

## Expected output
Each link: target path, anchor text, where it goes (section or sentence) and the reason (prerequisite, deeper
explanation, next step). When editing the body, the links placed in the MDX; in the task's format when it gives one.

## Error and escalation conditions
- No relevant site article exists: say so and name the article that would fill the gap, instead of linking a weak match.
- A suggested target is out of date or contradicts this article: flag it for an update instead of linking it.
