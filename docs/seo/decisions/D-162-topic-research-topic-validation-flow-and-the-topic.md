## D-162 Topic research: topic_validation_flow and the Topic validation crew check each selected topic before it is planned (2026-12-04)

- **Why.** The owner asked for "a flow that will do some research on a topic before adding it; if it is valid only then
  it should be added to the calendar". D-161 added the cheap checks (Search Console, demand). What only research can
  tell: is the topic's premise true (a planned "Next.js vs Traefik" brief said Traefik serves jithendar.com; Traefik was
  uninstalled on 2026-11-09), does it need a new article or a section of an existing one, and are there sources to
  write it from. Until now the first research happened while writing, after the calendar entry, the draft and its images.
- **Decision.**
  - **Flow.** `topic_validation_flow` (agent; its own run and pod; one run per set of topics at a time). Steps: load →
    context → review → report → plan. A selection run hands its selected topics to it when the setting is on, and
    plans nothing itself; Topics → Check runs it on one topic without planning (`plan: false`). Not schedulable.
  - **Crew.** "Topic validation crew": one reviewer with read-only tools (vector_search, read_article,
    fetch_allowlisted_docs), one topic per run so each source it reads belongs to that topic. Its prompt is editable like
    every crew's. Default skill `topic-validation`.
  - **Context.** Gathered by the flow, given as data: passages of the site's articles (cms_content), the articles that
    may already cover the keyword (the cannibalization check, moved before the calendar), and, when
    `RAG_REPOS_COLLECTION` names the repo index (empty by default), passages of the author's repositories, the source of
    truth for claims about the author's systems. moks-rag's access policy must also let this agent read that collection.
  - **Rules (code, `decide`).** No finished review, an unknown verdict, or "update an article" without naming one: held
    (the topic stays selected and is checked again at the next run; it is never let through). Premise false or verdict
    reject: rejected. Update existing (or substance "section"): routed to a `content_update` recommendation on the named
    published article (`content_update.topic_research`); an article that is not published holds the topic. Fewer
    independent sources than Research checks' minimum (D-152, the same `minimum`): rejected. Otherwise valid; an
    unchecked premise becomes a caveat for the writer.
  - **Writer.** The research's facts and caveats are added to the calendar entry's notes (the Editorial crew's brief).
  - **Settings.** `editorial_validation.research`, Settings → Editorial calendar → Topic validation ("Research each topic
    before it is planned"), off. It needs the validation switch on.
- **Shared code.** Planning and adding to the calendar moved to `app/flows/topic_planning.py` (selection and validation
  both use it). `settleTopic` (web) is the one way a topic that will not be planned is stored, for the cheap checks
  and the research.
- **Not in this decision.** The Topic validation crew is not replayable from Crews → Test run (the planning crew is
  not either). The repo index needs an access-policy change in moks-rag and the env var in the deployment.
