## D-70 Token chunking with code windows; one row per window
The chunker budgets tokens with the model's tokenizer (target 350, hard max 480, prefix included). An oversized code
block keeps one display copy (`content`) and is embedded as overlapping windows, one row each (`part`, `embed_text`),
so `similar_articles`' mean embedding and the HNSW index need no change; retrieval merges windows by content. The
chunker version is in the stored hash, so the first reindex after deploying re-embeds everything once. Measured: v4 had
16 % of inputs over 512 tokens; v5 has none.
