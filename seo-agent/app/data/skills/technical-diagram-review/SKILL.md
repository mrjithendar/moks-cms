---
name: technical-diagram-review
description: Review an architecture or flow diagram (draw.io or mermaid source, or its rendered image) against the article's text; correct components and arrows, readable labels, one idea per diagram. Use when a technical diagram is planned, generated or audited.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.1.0"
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
- A draft's technical diagram is written as a draw.io file (the Visual crew's diagram writer, D-209).
- An existing article's diagram is audited after the text changed, or the site drew it from a draw.io file.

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
8. Writing a draw.io file the site draws: use only the shapes and styles the task's rules list (a box, rounded box,
   ellipse, rhombus, cylinder, text, swimlane or group; fill, stroke and font colours, dashed, font size, bold;
   straight or orthogonal arrows with waypoints and classic, block, open or no arrowheads). Plain-text labels in the
   section's own words. No images, icons, stencils, links, URLs, HTML or custom properties: the site refuses the file.
9. Auditing a diagram the site drew from a draw.io file: the text equivalent you are given lists every box and arrow
   of the file. Check that the picture shows each of them legibly (no label cut off, overlapping or hidden behind an
   arrow) and that each matches the section; a box or arrow in the picture but not in the list is an error.

## Constraints
- Judge against the article and its sources only; never add components the text does not mention.
- Do not redesign for taste: report errors and legibility problems, then optional improvements, separately.
- Never include secrets, real IP addresses, internal hostnames or account ids in a diagram.
- A draw.io file the site draws stays within its subset; anything else is refused, not drawn approximately.

## Expected output
Verdict (pass, fix needed, redraw), then the problems found, each with severity (error: wrong component, wrong
arrow, missing element the text depends on; warning: legibility, naming, style) and the exact fix; in the task's
format when it gives one.

## Error and escalation conditions
- The diagram contradicts the text: an error; say which is right according to the sources, or that the text needs
  fact-checking.
- The source cannot be parsed or the image cannot be read: say so; do not review from the alt text alone.
