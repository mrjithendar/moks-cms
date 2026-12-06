---
name: technical-diagram-review
description: Review an architecture or flow diagram (draw.io or mermaid source, or its rendered image) against the article's text; correct components and arrows, readable labels, one idea per diagram. Use when a technical diagram is planned, generated or audited.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.0.0"
  owner: media
  task-kinds: diagram visual-audit
  requires: image-seo
---

# Technical diagram review

## Purpose
A diagram readers trust: every box and arrow matches what the article says and what the system does, and the
diagram is legible at the size it is shown.

## Activation criteria
- A diagram for an article is planned, has been drawn (draw.io XML or mermaid source) or rendered.
- An existing article's diagram is audited after the text changed.

## Required inputs
- The diagram source (draw.io XML or mermaid) and/or the rendered image.
- The article section the diagram illustrates, and the research notes for the system it shows.

## Execution instructions
1. List the components and connections the text describes; list those the diagram shows; compare both ways.
2. Check each arrow: direction (who calls whom, which way data flows), protocol or port labels where the text gives
   them, and no arrow between parts that do not talk.
3. Check names: exactly the names used in the text and the product's documentation (Service, Ingress, Pod…).
4. Check boundaries: clusters, namespaces, networks, accounts and trust zones drawn where the text relies on them.
5. Check legibility: labels readable at the display width, no overlapping lines or text, a consistent left-to-right
   or top-to-bottom flow, colour not the only way information is shown.
6. One idea per diagram: suggest splitting one that tries to show two flows.
7. Check the alt text describes the diagram's parts and flow (image-seo).

## Constraints
- Judge against the article and its sources only; never add components the text does not mention.
- Do not redesign for taste: report errors and legibility problems, then optional improvements, separately.
- Never include secrets, real IP addresses, internal hostnames or account ids in a diagram.

## Expected output
Verdict (pass, fix needed, redraw), then the problems found, each with severity (error: wrong component, wrong
arrow, missing element the text depends on; warning: legibility, naming, style) and the exact fix; in the task's
format when it gives one.

## Error and escalation conditions
- The diagram contradicts the text: an error; say which is right according to the sources, or that the text needs
  fact-checking.
- The source cannot be parsed or the image cannot be read: say so; do not review from the alt text alone.
