## Infographic drafts run on the Visual crew (2026-12-03, D-142)

- **Why.** "Draft from the text" failed with "Request failed (502)": the web app's call stopped at its 1,200 output
  tokens mid-JSON. The owner asked for it to use the crew image generator.
- **What changed.** With the SEO agent, a draft is a job of kind `infographic` (migration
  `0066_media_job_infographic.sql`) run by image_generation_flow: the Visual crew's new Infographic writing agent drafts
  the words, the web app checks every figure against the article and keeps the draft on the job, and the dialog follows
  the job (progress, Cancel). No image model: the site still draws it (D-141). Without the agent the direct call drafts
  it with 4,000 output tokens and answers 422 (not 502) when nothing usable came back.
- **Files.** `src/lib/infographics/jobs.ts` (new), `draft.ts`, `src/lib/media-gen/{jobs,callbacks,options}.ts`,
  `GenerateInfographicDialog.tsx`, `seo-agent/app/crews/visual.py`, `seo-agent/app/flows/media.py`, tests in
  `tests/infographics.test.ts` and `seo-agent/tests/test_media_flow.py`.
- **After deploy.** The crewconfig files (jithendar.com `crewconfig/`) learn the new agent at the next *Write to Git*.
