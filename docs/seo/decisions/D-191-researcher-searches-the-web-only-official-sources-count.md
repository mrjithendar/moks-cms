## D-191 The researcher searches the web; only official sources count (2026-12-13, KAN-13)

- **Problem.** Calendar item "GPT-6.3 Astra: What to Check Before You Switch" stopped twice (runs 22419d1f and
  ef223c6c) with "Research insufficient: 1 independent source(s) behind the verified claims; your minimum is 2". The
  Editorial Researcher could only fetch the built-in documentation sites plus Agent limits → "Extra documentation sites
  agents may read" (none set); openai.com was on neither, so OpenAI's announcement was never read and every verified
  claim rested on the site's own October roundup. Adding each vendor by hand does not scale with news.
- **Owner decision.** Instead of a fixed list: let the researcher search Google and find official sites. Asked which
  search: **DataForSEO SERP** (already configured and budgeted; pages come through the web app's guarded fetcher),
  not Claude's server-side web search. Asked what counts: **official sites only**; any result may be read, but blogs
  and news sites found through search never pass the gate on their own.
- **What was built.** Research checks → **Search the web** (`editorial_research.webSearch`, off by default) and
  **Web searches per research** (`webSearchMaxPerRun`, 1–100, empty = no cap beyond the DataForSEO monthly budget).
  The calendar brief carries `researchRules.webSearch`; content_research_agent_flow then gives the researcher
  `web_search` and `official_site` (prompt version `+web`) with a rule to find the primary source and confirm the
  vendor's site. `src/lib/editorial/web-research.ts`: the two callbacks (live `serp/google/organic/live/regular`, depth
  10, the SEO settings' location and language), each recorded as a `seo_sync_jobs` row `dataforseo_research` with
  correlation id = the flow run id (no migration; `DFS_SPEND_JOB_TYPES` counts it in the monthly spend). `fetchDocs`
  adds the run's result hosts and official sites to the allowlist when given the run id and the switch is on.
- **Official.** A documentation site the crews may always read, or the registrable domain `official_site` confirmed
  for the run: Google's first organic result for the vendor's name, skipping Wikipedia, Wikimedia, YouTube, Reddit, X,
  Facebook, Instagram, LinkedIn, Medium, Substack, GitHub, GitLab, Stack Overflow/Exchange, Quora and Crunchbase
  (`NEVER_OFFICIAL`). The registrable domain is the last two labels, three under `co|com|org|net|gov|ac|edu.<cc>`;
  no public-suffix dependency.
- **Gate.** `saveResearch`: when the run searched the web, an external source whose host came from its search results
  counts only when it is official; the topic's own sources and anything not found through search count as before.
  Sites are now counted by registrable domain everywhere (a site's hosts are one source), and this site's own full URL
  is turned into its path (it was counted as a second site beside "this site"). The error names the web-found hosts
  that were not counted; the brief's `searchData.attribution.notOfficial` lists them.
- **Not changed.** new_article_flow's Editorial crew (the rollback path) does not search; custom crews cannot hold the
  tools. Nothing is searched while the switch is off, DataForSEO is off or its credentials are missing: the tools answer
  with the reason and the research goes on without them.
