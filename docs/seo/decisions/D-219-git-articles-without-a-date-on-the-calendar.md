## D-219 Git articles without a date are shown on the Calendar's landing tab (2026-12-13)

- **Problem.** An article pushed from Git becomes a calendar item that is never dated automatically (D-199,
  `schedule_origin` person). The Calendar opens on the Scheduled tab, which lists only dated items, so on 2026-12-13
  the owner pushed "Building the Self-Installing Lab" (item c347de8f) and "Planning a Lab Sandbox…" (793fe666) and saw
  neither: they were under Unscheduled. (Topics did not list them either; D-217 covers that.)
- **Decision.** Needs attention (D-212) gets a row for Git items in the unscheduled phase: the count, a "Which" list of
  their titles (each linking to its item) and "Show them", which opens Unscheduled filtered to source Git. The row is left
  out while that view is already open. Nothing is dated for the owner: the date stays a person's choice.
- **Consequence.** A pushed article is visible from the page the Calendar opens on until someone schedules it.
