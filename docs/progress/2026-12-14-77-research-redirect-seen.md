## A redirected documentation page counts as read under both addresses (2026-12-14)

- KWOK research run 089afff5 read the topic's CNCF post (D-303), but cncf.io redirected to www.cncf.io. The fetch
  tool recorded the requested address only, while its answer showed the final one; the researcher cited that, and
  `Seen.knows` dropped every citation: 13 facts, 0 sourced.
- `seo-agent/app/tools/__init__.py`: `ToolContext._record` reports both the requested and the final address to
  `on_source` (documentation pages and Docling conversions).
- Test: `seo-agent/tests/test_agents.py`. After release: run the KWOK research again.
