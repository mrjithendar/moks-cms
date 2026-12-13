## D-45 Direct SQL for pgvector, and a custom chunker
`langchain-postgres` (0.0.19) owns its table layout. The brief's `seo_article_chunks` needs an article foreign key,
heading path, anchor and content hash, and the column dimension follows the embeddings model. Direct SQL is simpler,
so `langchain-postgres` isn't installed. LangChain is still used for the model wrapper (`langchain-anthropic`,
`langchain-core` messages) and LangGraph. LangChain's `MarkdownHeaderTextSplitter` was tried and dropped: it removes
blank lines, so paragraph boundaries are lost, and it can't tell repeated headings apart, which breaks rehype-slug's
`-1` anchors. Both were caught by tests. `seo_article_chunks` is created by `seo-agent` when the extension exists,
not by the web app's migrations.
