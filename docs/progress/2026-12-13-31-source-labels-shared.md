## One list of source labels for Calendar, Topics and Results (KAN-102, 2026-12-13)

The three pages each kept their own map of source labels, and they had drifted apart.

- New `src/lib/editorial/source-labels.ts`: `CALENDAR_SOURCE_LABEL` (every calendar `Source`), `TOPIC_SOURCE_LABEL`
  (topic source kinds) and `sourceLabel()` for Results (topic kinds first, then calendar sources, then the raw key).
- Results showed raw keys (`editorial`, `ai`, `measured`, `ml`, `analytics`, `x`) for articles without a topic: it now
  shows their labels. "Added by a person" on Results is now "Added by hand", as on Calendar and Topics; "Discovery" is
  "Topic discovery".
- The comment on the `Source` type lists all ten sources.
- Not changed: the `source:<…>` skill tag help. Its values are the brief's raw sources (`ask`, `promotion` are right),
  but since #379 (D-197) no flow emits the editorial tags, so skills with `source:` / `intent:` / `queries:many` /
  `revise` tags never apply. Left for the owner to decide.
- Tests: `tests/source-labels.test.ts`.
