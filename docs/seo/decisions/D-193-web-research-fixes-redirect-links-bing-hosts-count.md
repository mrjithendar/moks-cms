## D-193 Web research fixes: Google redirect links, Bing, hosts count again, the researcher knows the minimum (2026-12-13, KAN-13)

- **Problem.** With D-191 live and switched on, two news items still stopped with "Research insufficient: 1 independent
  source(s) … your minimum is 2" (runs 2604a410, 36f6dae0). Three causes:
  1. DataForSEO's Google SERP (regular and advanced) returned Google's redirect links as every organic result
     (`https://google.com/goto?url=…`, domain google.com; titles were URLs, and Google's order was odd: a trading site
     first for "OpenAI", YouTube first for an AWS question). The run's fetchable hosts were "google.com" only: nothing
     found could be read. The links do lead to the page: 301 to www.google.com, then 302 to the page.
  2. D-191 counted a site's subdomains as one site. Vendor-only news (docs.aws.amazon.com and the aws.amazon.com
     What's New post) then has one official source, so "only official sources count" plus a minimum of 2 could never pass.
  3. The researcher was not told the minimum: the AWS brief rested all 15 claims on the docs page alone, though the
     announcement was given.
- **Fixes.** (1) Redirect links are followed on the server (Google hosts only, ≤ 3 hops, 5 s each, https pages only);
  unresolved ones are dropped. A search left with fewer than three results also asks DataForSEO's Bing SERP (Bing's
  results were clean); the job row records `engine`. `official_site` always asks both and takes the first candidate in
  their top five (skipping never-official sites) whose site both show; with one engine empty, the other's first.
  (2) Sources count by host again, as D-152 always did; `siteOf` stays only for naming a confirmed official site.
  (3) content_research_agent_flow tells the researcher the item's minimum (the web app's `requiredSources` rule) and to
  list every source of a fact in `more_source_urls`; prompt version `+min`.
- **Cost.** At most two SERP requests per search (about $0.004), plus up to ten redirect lookups to Google (free).
- **Not changed.** Only official sources found through search count; topic sources count as before. A topic source on a
  host outside the documentation list is still not fetchable unless a search returns its host.
