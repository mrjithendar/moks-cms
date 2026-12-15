## Media library and Review queue stop reading every post body and draft three times (fix, 2026-12-15)

**Before:** on an idle web pod (Admin → System → Request load, 10:42-10:44 UTC) the Media library took 1.6-2.6 s and
the Review queue about 1.7 s on every visit, while most admin pages answered in under half a second. The Media
library counted where each file is used by reading every post and page body, drafts included, into the web pod and
scanning them with a regular expression. The Review queue ran its full queue query three times (the list, then the
whole blog queue and the whole news queue only to count them), each time reading every open draft with its article
snapshot and summarising its changes.

**After:** `mediaUsage` (lib/media.ts) lets PostgreSQL find the `/media/{id}/` references with `regexp_matches` and
returns one row per file id with the number of posts and pages that name it, so only ids cross the wire; the counts
are the same as before. The Review queue counts waiting drafts per collection with one grouped `count(*)`
(`reviewQueueCounts` in lib/seo-intel/drafts.ts, capped at the queue's 300 like before) and runs the queue query once.
