## D-179 Research, drafting and images as three flows: content_research_agent, draft_topic, add_images_to_draft (2026-12-06)

- **Why.** Owner brief "Phase 6: research, article drafting and image generation" (2026-12-06). Owner answers: a
  switch with rollback (Editorial calendar → Settings → Research checks → Research first, off by default;
  `new_article_flow` stays for Improve, regenerate and rollback until Phase 10); the drafting flow does its own
  research when it runs (at drafting time), not when a topic is scheduled. The owner's own note (Work/content.txt):
  when schedule_topic finishes, draft the scheduled topic (status drafting), add a featured image and diagrams, check
  the facts in the lab, and schedule only once the facts pass.
- **The switch.** `editorial_research.researchFlows` (setting `editorial_research`, beside the source minimums).
  On: a calendar draft (`runEditorialCrew` with trigger `calendar`) starts `content_research_agent_flow` in place of
  `new_article_flow` (`draftingFlow` in `lib/seo-agent/orchestrate.ts`); every other trigger (Improve, regenerate,
  a person's Generate draft from the editor) still runs `new_article_flow`. Off again: the next draft goes the old
  way; briefs, drafts and images already made stay.
- **Drafting after scheduling.** With the switch on, `scheduleCommitCallback` (D-178) drafts each entry it just
  scheduled through `draftIfScheduled`, the same path as picking a date: at once, or at its preparation time when the
  owner set a lead, and held back while paused with "also stop writing and images". The item becomes `drafting` with
  its CMS draft post. Off: as D-178 left it (preparation lead or a person). A draft that does not start never undoes
  the scheduling; schedule_topic_flow logs which entries started.
- **content_research_agent_flow** (`seo-agent/app/flows/content_research.py`): load → gather (moks-rag `seo_intel`
  and site articles, best effort; stored search data from `POST /editorial/research/search`, never a live paid
  DataForSEO request) → research (Phase 3 Editorial Researcher, tier cms-primary, skills content-research and
  fact-checking) → store (`POST /editorial/research`). The brief (`seo_editorial_research`, one row per run, upsert on
  `run_id`) has topic and scope, search intent, summary, findings, claims with evidence and source ids, sources (URL,
  title, publisher, date, reliability, kind), conflicts, gaps, a suggested outline, internal links (published paths
  only), the model and a timestamp. Nothing is invented: the agent's post-processing drops every URL it was not given
  or did not fetch; the web app keeps http(s) URLs and published site paths, never marks a claim without a source
  verified, and stores the brief `insufficient` when the owner's minimum of independent sources (D-152) is not met.
  Insufficient or failed stops the item ("Research insufficient: …") and nothing is written.
- **draft_topic_flow** (`app/flows/draft_topic.py`): reads the latest brief (`GET /editorial/research/{id}/latest`;
  none → `research_failed`), the Phase 3 Content Writer (cms-primary; skills editorial-writing,
  seo-content-optimization, internal-linking, image-seo) writes from the verified claims and the brief's sources only,
  then a deterministic check (CMS lengths, slug form, focus keyword, allowed content type, sources where the type needs
  them), the lab check, and the web app's usual validation; one more attempt with the problems, then
  `generation_failed`. **Lab check** (the owner's "use lab and check facts"): the writer is given the Editorial crew's
  lab instructions and marks safe commands with `verify="sandbox"` / `verify="k3s-ro"`; each runs in the ephemeral
  lab (the step new_article_flow has, now shared in `app/flows/lab_verify.py`). A command that fails is a fact-check
  flag of severity error on the draft, so the pipeline's validation stops the item at `validation_failed` and it is
  never scheduled until a person fixes it; once validation passes, the publishing policy schedules it for its date. The document
  has H1, SEO title, meta description, slug, focus and secondary keywords, excerpt, body, Open Graph title and
  description, canonical URL and schema.org type (derived), content type, suggested category and tags, source
  references (a subset of the brief's sources) and `topic.original` / `topic.improved`. `save_draft` records
  `seo_drafts.research_id`.
- **Hand-off** (`lib/seo-intel/handoff.ts`): a draft with a research id fills only empty fields of the post (focus
  keyphrase, social title and description, sources, tags; the excerpt as description when it fits 50–160) and a
  content type only when the collection allows it and its sources are there. It never writes the canonical URL or the
  category (a suggestion in the draft only). No cover job here: the images flow makes the cover.
- **add_images_to_draft_flow** (`app/flows/draft_images.py`, web `lib/editorial/draft-images.ts`): plan (cover, then
  diagrams and illustrations in section order from the owner's Images in drafts settings; images already in the body
  recorded as `inline_image`) → follow (settle every 15 s until nothing is being made) → finish (`images_ready`,
  `images_partial`, `images_failed`). It reuses the site's image generation: the cover and illustrations through
  `image_generation_flow` (the editor's one-click requests), technical diagrams as infographics drawn by the site
  (their spec is kept as `diagram_source`, editable). Not draw.io: the site has no draw.io generator or renderer; the
  owner's note asks for draw.io diagrams, which stays open. Each row of `seo_draft_images` keeps filename, alt, title,
  description, caption, asset type, credit, post and position, section, width, height, file size, MIME and generation
  metadata (job, model, prompt, purpose). Alt text is the one the librarian wrote from the finished image; alt text
  that is empty, too long, starts "image of" or reads like a keyword list is flagged (`alt_issues`), and an
  illustration with no alt text is not put in the draft. The owner's limit on generations at once makes the next
  image wait (`requested`, no job, "Waiting to start: …") instead of failing; it is asked again on the next settle.
  Nothing is published or scheduled.
- **Recovery.** The editorial tick follows a research draft's images (`checkDraftImages` in `pipeline.ts`): it waits
  for the images flow while one is queued or running, or for 10 minutes after the draft when none started, then plans
  the images itself; failed rows can be asked again (Retry images on Editorial calendar → Pipeline); only the cover is required to move
  on, as on the Editorial crew's path. Under D-184's pause with "also stop writing and images" nothing is planned or
  started (the plan and settle callbacks check it too, and the flow ends `images_held`); finished images are still
  placed, and the tick plans the rest after Resume.
- **Chain on the workflow engine (D-176).** Event triggers: `draft_topic_flow` after a research run with outcome
  `research_complete`, `add_images_to_draft_flow` after `draft_ready`. None is retryable (each calls a model or starts
  jobs). Credentials: research {llm, rag}, draft {llm}, images none.
- **Admin.** `GET /api/admin/editorial/calendar/{id}/research` (latest brief and history) and `…/images` (the draft's
  image rows); Retry images works on both paths. Migration 0076 (+ rollback) adds the two tables and
  `seo_drafts.research_id`.
