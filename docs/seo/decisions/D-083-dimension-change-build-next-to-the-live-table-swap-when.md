## D-83 Dimension change: build next to the live table, swap when complete
Dropping the live table on start-up lost the index on a failed or reverted provider change. The new table is built
as `seo_article_chunks_next` and swapped in one transaction after a complete reindex. Answers still fall back until
the swap (old vectors can't be searched with the new model), so no automatic reindex was added to start-up: the
container builds before the web app is guaranteed reachable, and the manual step was already documented.
