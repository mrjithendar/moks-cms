## D-434 Articles drafted from Lab experiment evidence, with a publication hold while the evidence changes (KAN-217, Phase 38, 2026-12-17)

- **Why.** Phase 38 asks that an article built on a Lab experiment is written from that experiment's verified
  evidence only: no invented figures, no stale evidence, no misleading comparisons, no claim of cleanup that was not
  verified; inconclusive results marked as such; source links, cost reconciliation and zero residual resources
  checked; a reviewable draft and never automatic publishing. The Calendar item could already be linked to an
  experiment (`lab_experiment.calendar_item_id`), but the writer saw nothing of the experiment and publication did
  not look at it.
- **Decision.**
  1. **One evidence view.** `src/lib/lab-experiments/article/evidence.ts` builds `lab-article-evidence/v1` from the
     stored chain only (newest run, its non-invalidated benchmark summary, billing lines, cloud resources, approved
     charts of the current summary, the newest publication). It is `ready` only when the run finished with a
     verified, empty teardown, no resource of the experiment is left undeleted, the summary is valid, the generator
     still produces the source the run used, and the billing lines still add up to the measured spend the summary
     recorded. Otherwise it is `blocked` with the reasons. Facts carry references (`exp:<summary>:…`); comparisons
     whose 95 % interval crosses zero go to `inconclusive`; per-million costs are given only as projections worded
     as estimates. A digest covers everything the article may state (charts excluded).
  2. **Writer.** `calendarBrief` adds `labExperiment` for a linked item. `draft_topic_flow`
     (`seo-agent/app/flows/experiment_evidence.py`) stops with the reason when the evidence is blocked or switched
     off; when ready, the experiment's facts lead the research, the moks-lab pull request is the only source added
     (none when there is no https link), and the writing checks require "How we tested this", "Reproduce this
     experiment" and "Limitations", refuse a projection worded as a measurement, a winner claim without a conclusive
     comparison and its memory size, an unmarked simulated run, and any figure that is not in the evidence (those
     flags are errors on a Lab draft). The draft stores `lab_experiment` (experiment, run, summary, digest, mode).
  3. **Save check.** `validateNewArticle` refuses a draft whose evidence no longer holds or changed since it was
     written (digest), and a malformed reference.
  4. **Publication hold.** `publicationEligibility` gets a `lab` gate (`labArticleHold`). A Lab-linked item always
     needs a person's approval, even with the approval setting off. It is held (`lab_evidence`, requirement 3) when
     its draft was not written from the evidence, when the evidence changed or is blocked, when the draft came from a
     simulated run, and when the reproduction bundle is not merged in moks-lab (so the source link cannot be
     verified).
- **Rollback.** `LAB_EVIDENCE_DRAFTS` is off by default: a Lab-linked item then gets no figures and the flow stops
  with a note to write it by hand (manual review). Earlier drafts and revisions are kept; the hold and the approval
  requirement stay either way. No migration.
- **Tests.** `tests/lab-article-evidence.test.ts` (fixture end to end on PGlite: ready evidence, each blocker, the
  switch, the save check, the hold and the approval) and `seo-agent/tests/test_experiment_evidence.py` (writer
  input, fabricated numbers, projections, comparisons, sections, simulated runs, blocked and disabled evidence, no
  publishing).
- **Open.** Not deployed. The acceptance criteria also ask for an owner-approved AWS trial before production
  sign-off: that needs the owner's yes and has not been run.
