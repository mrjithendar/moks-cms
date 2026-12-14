## D-296 The draft check checks every link with HEAD requests, outside the lab; a broken one is a warning (KAN-133, 2026-12-14)

- **Context.** KAN-133 (epic KAN-124): drafts went to review with links nobody had opened. The lab sandbox could fetch
  them, but its egress is locked down on purpose. Owner, 2026-12-14: seo-agent checks every URL in a draft, not the
  lab; requests are HEAD, or a GET that does not read the body; a broken link or wrong endpoint is a warning flag on
  the draft, with the existing fact-check flags.
- **What existed.** The weekly broken-link check (`src/lib/seo-intel/broken-links.ts`) checks published content with the
  guarded public fetcher (private addresses refused on every hop, `JithendarSEOAudit/1.0` User-Agent), classes
  401/403/429/999 as `blocked`, and checks own-site paths against the site. The draft check reuses it:
  `checkInternal`, `checkExternal`, `normalizeLink`, the fetcher, the User-Agent. Every fetch seo-agent asks for
  already goes through the web app's guarded fetcher (`/fetch-docs`, `/news/fetch`); this one does too.
- **Decision: where.** The verify step of `draft_topic_flow` and the lab step of a Git article in
  `add_images_to_draft_flow` call `LabVerification._check_links` after the lab commands, whether or not the lab is on.
  seo-agent collects the URLs (`app/execution/links.py`) and sends them to `POST /editorial/link-check`.
- **Decision: what is left out.** localhost and `.localhost`; example.com/.org/.net, `.example`, `.test`, `.invalid`;
  private names (`.local`, `.internal`, `.lan`, `home.arpa`, a host without a dot such as `grafana:3000`); IP addresses
  that are not public; ports other than 80 and 443 (the guarded fetcher refuses them); placeholders (`{ } < > $ *`,
  `...`, `your-`, `placeholder`, `changeme`, `xxx`), which inside a code block or inline code are examples. The web app
  refuses private addresses again on every hop.
- **Decision: requests.** HEAD first (`linkFetcher(…, "HEAD")` in `crawler.ts`). When the server answers HEAD with
  400/403/404/405/501 or not at all, a GET that closes the connection when the headers arrive (`GET_HEADERS`); no body
  byte is read. Own-site URLs are checked against the site, not fetched.
- **Decision: settings.** Timeout and redirects are the crawler's (`crawler.timeoutMs`, default 10,000 ms, the same as
  the weekly check's fetch timeout; `crawler.maxRedirects`). The cap on external URLs is the weekly check's
  `links.check.maxExternalPerRun`. New: `links.check.draftConcurrency`, how many URLs at a time, default 1 (the weekly
  check fetches one URL after another). The seo-agent call has only a connect timeout; the flow run's time limit bounds it.
- **Decision: results.** `broken` (404/410, or an own-site path that is no page) and `error` (timeout, DNS, 5xx) are
  warning flags: `{claim: url, reason: "Link check: …", severity: "warning"}`, stored as `needs_fact_check` like every
  fact-check flag. `blocked` (401/403/429/999: the site refuses bots) is its own soft result: counted in the run log,
  no flag. Redirects are fine. Warnings never stop the pipeline.
- **Decision: Mark fixed.** A link-check warning (its message contains ": Link check: ") gets the editor's Mark fixed
  button like a fact-check error (`isResolvable` in `draft-flags.ts`, `isLinkCheckNote` in `note-kind.ts`). It is then
  struck through with who fixed it; nothing else changes. `LINK_CHECK_PREFIX` is the same text in seo-agent and the web
  app (a test reads both).
- **Logs (D-274 style).** `link_check_started` (how many links, how many left out and why), `link_broken` /
  `link_unreachable` per bad link, `link_check_finished` ("12 links checked, 10 working, 2 warnings on the draft …,
  1 site refusing automated checks, so not judged (…)"), `link_check_nothing`, `link_check_not_run`. The web app logs
  `draft_link_check` with the counts. The step record's detail has `links`.

_Owner, 2026-12-14: `links.check.draftConcurrency` allows 1–5 (default 1)._
