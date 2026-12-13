## D-64 Shared service functions
`app/services/{content,review,seo_data}.py` are the single implementation behind the internal API, the crews' tools
(`vector_search` calls `content.search`) and both MCP servers. The admin read tools wrap the web app's own TypeScript read
models (`overview`, `keywordTable`, `articlePanel`, `reviewQueue`, `getDraft`, `latestScan`) through new callback routes,
so MCP shows exactly what the dashboard shows. `explain_traffic_change` is the one new query (period-over-period by
query/page, device and country from `seo_gsc_query_daily`).
