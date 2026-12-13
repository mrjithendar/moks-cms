## D-222 Topics shows "Validation failed" apart from "Ready to review" (2026-12-13)

- **Problem.** A scheduled topic follows its calendar item (D-213). Both `ready_for_review` and `validation_failed`
  mapped to the stage "Ready to review", so an article whose checks failed looked ready for approval (seen on the two
  lab articles pushed from Git). #406 listed this as left for the owner; the owner asked to keep them apart.
- **Decision.** New stage and filter `checks_failed`, labelled **Validation failed** (danger), after Ready to review.
  The row shows the item's pipeline note (the reasons) and links to the post. The older stage for a topic whose
  validation run errored (`validation_status` failed, under More) is relabelled **Validation error**, so the two are
  not confused. Its filter id `failed` is kept for old links.
